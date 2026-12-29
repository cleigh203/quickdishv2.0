// Offline regression coverage: no live backend, camera, or purchase calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import { matchRoutes } from 'react-router-dom';
import { nutritionSchema } from '../src/lib/nutritionSchema.ts';
import { isProductBarcode } from '../src/lib/productBarcode.ts';
import { catalogCategory, validateRecipe } from '../supabase/functions/_shared/bulkRecipeValidation.ts';
import ts from 'typescript';
const read = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8');
// These historical modules import bundled images. Use deterministic image placeholders;
// evaluate the real recipe objects without a browser or network.
async function loadData(path, resolve) {
  const code = ts.transpileModule(await read(path), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true}}).outputText;
  const module = {exports: {}};
  new Function('require', 'module', 'exports', code)(resolve, module, module.exports);
  return module.exports;
}
const images = (id) => {
  if (/^@\/assets\/[^\n]+\.(?:jpg|jpeg|png|webp)$/.test(id)) return id;
  throw new Error('Unexpected data dependency: ' + id);
};
const newRecipesModule = await loadData('src/data/newRecipes.ts', images);
const { allRecipes } = await loadData('src/data/recipes.ts', (id) => id === './newRecipes' ? newRecipesModule : images(id));
const nutrition = {calories: 250, protein: 12, carbs: 25, fat: 10, fiber: 4, sugar: 3, servingSize: '1 cup'};
test('nutrition retains valid values without inventing estimates', () => assert.deepEqual(nutritionSchema.parse(nutrition), nutrition));
test('nutrition rejects null, incomplete objects, and incorrect types', () => {
  for (const sample of [null, {}, {...nutrition, calories: '250'}, {...nutrition, sugar: undefined}]) assert.equal(nutritionSchema.safeParse(sample).success, false);
});
test('nutrition rejects negative and nonfinite values', () => {
  for (const sample of [{...nutrition, calories: -1}, {...nutrition, protein: Infinity}, {...nutrition, fat: NaN}, {...nutrition, servingSize: ''}]) assert.equal(nutritionSchema.safeParse(sample).success, false);
});
test('barcode formats preserve leading zeroes and support common lengths', () => {
  for (const value of ['000001', '01234567', '012345678901', '0123456789012', '00123456789012']) assert.equal(isProductBarcode(value), true);
});
test('barcode validation rejects QR links, nonnumeric input, invalid lengths and whitespace', () => {
  for (const value of ['', '12345', '123456789012345', 'https://example.invalid', '123456A', '123456\n', ' 123456', 123456, null, undefined]) assert.equal(isProductBarcode(value), false);
});
test('all legacy recipe records retain essential fields and valid ingredient shapes', () => {
  assert.ok(allRecipes.length > 100);
  for (const recipe of allRecipes) {
    for (const field of ['id', 'name', 'description']) assert.ok(typeof recipe[field] === 'string' && recipe[field].trim(), field);
    assert.ok(Array.isArray(recipe.ingredients), recipe.id);
    assert.ok(Array.isArray(recipe.instructions) && recipe.instructions.length > 0, recipe.id);
    for (const ingredient of recipe.ingredients) {
      assert.equal(typeof ingredient.item, 'string', recipe.id);
      assert.equal('nutrition' in ingredient, false, recipe.id);
    }
  }
});
test('router recognizes known payment return routes exactly', async () => {
  const app = await read('src/App.tsx');
  const routes = [...app.matchAll(/<Route path="([^"]+)"/g)].map((match) => ({path: match[1]}));
  for (const path of ['/premium/success', '/checkout-success', '/billing', '/payment-success']) assert.equal(matchRoutes(routes, path).at(-1).route.path, path);
});
test('profile greeting uses a real selected database column', async () => {
  const source = await read('src/pages/Index.tsx');
  assert.match(source, /select\('display_name'\)/);
  assert.doesNotMatch(source, /select\('display_name, full_name'\)/);
  assert.match(await read('src/contexts/AuthContext.tsx'), /display_name: displayName/);
});
test('native scanner uses the supported plugin with account and generation guards', async () => {
  const source = await read('src/pages/Pantry.tsx');
  assert.match(source, /@capacitor-mlkit\/barcode-scanning/);
  assert.doesNotMatch(source, /@capacitor-community\/barcode-scanner/);
  assert.match(source, /activeOwner\.current === owner && scanGeneration\.current === generation/);
  assert.match(source, /isProductBarcode\(barcode\)/);
});
test('speech uses supported plugin events and handles permission denial', async () => {
  const source = await read('src/hooks/useVoiceSearch.ts');
  assert.match(source, /addListener\('partialResults'/);
  assert.match(source, /addListener\('listeningState'/);
  assert.match(source, /permission\.speechRecognition !== 'granted'/);
  assert.doesNotMatch(source, /addListener\(["'](?:result|end|error)["']/);
});
test('scoped tar update supports the Capacitor CLI extraction API', async () => {
  const require = createRequire(import.meta.url);
  const capRequire = createRequire(require.resolve('@capacitor/cli/package.json'));
  const tar = capRequire('tar');
  const root = await mkdtemp(join(tmpdir(), 'quickdish-tar-'));
  try {
    const input = join(root, 'input'); const output = join(root, 'output');
    await mkdir(input); await mkdir(output);
    await writeFile(join(input, 'test.txt'), 'QuickDish fixture');
    const archive = join(root, 'fixture.tar.gz');
    await tar.create({file: archive, cwd: input, gzip: true}, ['test.txt']);
    await tar.extract({file: archive, cwd: output});
    assert.equal(await readFile(join(output, 'test.txt'), 'utf8'), 'QuickDish fixture');
  } finally { await rm(root, {recursive: true, force: true}); }
});

const bulkFixture = {
  name: 'Weeknight chickpeas', description: 'Simple chickpeas and rice', prepTime: 5, cookTime: 15,
  servings: 4, difficulty: 'Easy', cuisine: 'International', ingredients: [{amount: 2, unit: 'cups', name: 'cooked chickpeas'}],
  instructions: ['Warm the chickpeas and serve with rice.'], tags: ['quick'],
  nutritionalInfo: {calories: 300, protein: 12, carbs: 40, fat: 9, fiber: 8, sugar: 4},
};
test('bulk model output is normalized to the frontend recipe data contract', () => {
  const result = validateRecipe(bulkFixture, 'Quick and Easy');
  assert.equal(result.valid, true);
  assert.deepEqual(result.recipe.ingredients, [{item: 'cooked chickpeas', amount: '2', unit: 'cups'}]);
  assert.equal(result.recipe.difficulty, 'easy');
  assert.equal(result.recipe.nutrition.fiber, 8);
});
test('bulk generator rejects malformed or incomplete model output', () => {
  for (const input of [null, [], {}, {...bulkFixture, servings: 0}, {...bulkFixture, cookTime: -1}, {...bulkFixture, instructions: [7]}, {...bulkFixture, ingredients: [{amount: 2, unit:'cups'}]}]) {
    assert.equal(validateRecipe(input, 'Quick and Easy').valid, false);
  }
});
test('bulk Quick and Easy recipes must meet their time limit', () => {
  assert.equal(validateRecipe({...bulkFixture, cookTime:25}, 'Quick and Easy').valid, false);
  assert.equal(validateRecipe({...bulkFixture, cookTime:25}, 'Family Approved').valid, true);
});
test('bulk nutrition is absent rather than invented if model fields are missing or invalid', () => {
  for (const info of [null, {calories:300}, {...bulkFixture.nutritionalInfo, fiber: -1}]) {
    const result = validateRecipe({...bulkFixture, nutritionalInfo:info}, 'Quick and Easy');
    assert.equal(result.valid, true); assert.equal(result.recipe.nutrition, null);
  }
});
test('legacy and canonical category identifiers resolve to the current catalog taxonomy', () => {
  assert.equal(catalogCategory('One Pot Wonders'), 'One Pot Meals');
  assert.equal(catalogCategory('Healthy Bowls'), 'Clean Eats');
  assert.equal(catalogCategory('Seasonal Favorites'), 'Seasonal Favorites');
  assert.equal(catalogCategory('Halloween'), 'Seasonal Favorites');
});
test('bulk generation validates before insertion and writes the normalized category', async () => {
  const source = await read('supabase/functions/generate-bulk-recipes/index.ts');
  assert.ok(source.indexOf('validateRecipe(recipe, category)') < source.indexOf('.insert(dbRecipe)'));
  assert.match(source, /category: catalogCategory\(category\)/);
  assert.match(source, /nutrition: normalized\.nutrition/);
  assert.doesNotMatch(source, /fiber: 0|sugar: 0/);
});

test('private environment and signing material cannot be tracked in the release branch', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], {encoding: 'utf8'}).split('\0').filter(Boolean);
  const forbidden = tracked.filter(path => {
    const name = basename(path);
    return name === '.env' || (name.startsWith('.env.') && name !== '.env.example') || /\.(?:jks|keystore|pfx|p12)$/i.test(name) || name === 'key.properties';
  });
  assert.deepEqual(forbidden, [], 'Remove private environment/key files from Git tracking');
  assert.ok(tracked.includes('package-lock.json'));
  assert.ok(!tracked.includes('bun.lockb'), 'Use one audited npm lockfile');
});
