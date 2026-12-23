import { useState, useEffect, useMemo, lazy, Suspense, useRef } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { useSmartNavigation } from "@/hooks/useSmartNavigation";
import { Search, TrendingUp, Sparkles, HelpCircle, Mic, MicOff, Play, FastForward, Rewind, RotateCcw, Timer, CheckCircle, X, Heart, CalendarDays, ShoppingCart, ChevronRight } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useRecipes } from "@/contexts/RecipesContext";
import { useSavedRecipes } from "@/hooks/useSavedRecipes";
import { Recipe } from "@/types/recipe";
import { BottomNav } from "@/components/BottomNav";
import { getRecipeImage } from "@/utils/recipeImages";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import RecipeDetail from "./RecipeDetail";

const AiGenerationPrompt = lazy(() => import("@/components/AiGenerationPrompt").then(m => ({ default: m.AiGenerationPrompt })));

const Index = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const { recipes: allRecipes, isLoading: isLoadingRecipes } = useRecipes();
  const { saveRecipe, isSaved, unsaveRecipe } = useSavedRecipes();
  const { toast } = useToast();
  const [searchQuery, setSearchQuery] = useState("");
  const [featuredRecipes, setFeaturedRecipes] = useState<Recipe[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAiPrompt, setShowAiPrompt] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const recognitionRef = useRef<any>(null);
  const [filters, setFilters] = useState({
    prepTime: 'all', // 'all', '15', '30', '45'
    difficulty: 'all', // 'all', 'easy', 'medium', 'hard'
    dietary: [] as string[] // ['vegan', 'gluten-free', 'dairy-free']
  });

  const [userProfile, setUserProfile] = useState<any>(null);
  const [greeting, setGreeting] = useState({ title: '', question: '' });
  const [selectedRecipe, setSelectedRecipe] = useState<Recipe | null>(null);

  useEffect(() => {
    const fetchProfile = async () => {
      if (!user) return;
      
      const { data, error } = await supabase
        .from('profiles')
        .select('display_name, full_name')
        .eq('id', user.id)
        .single();
      
      if (data) {
        setUserProfile(data);
      }
    };
    
    fetchProfile();
    
    // Set up a listener to refetch when profile changes (e.g., when user updates their name)
    const channel = supabase
      .channel('profile-changes')
      .on('postgres_changes', 
        { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `id=eq.${user?.id}` },
        () => {
          fetchProfile();
        }
      )
      .subscribe();
    
    return () => {
      supabase.removeChannel(channel);
    };
  }, [user]);

  // Use display_name first (what's shown in profile), then fallback to full_name, then user_metadata, then 'Chef'
  const firstName = userProfile?.display_name?.split(' ')[0] || 
                    userProfile?.full_name?.split(' ')[0] || 
                    user?.user_metadata?.full_name?.split(' ')[0] || 
                    'Chef';

  // Time-based greeting
  useEffect(() => {
    const hour = new Date().getHours();
    let greetingTitle = "Good Evening";
    let greetingQuestion = "What sounds delicious tonight?";
    
    if (hour < 12) {
      greetingTitle = "Good Morning";
      greetingQuestion = "Ready for breakfast?";
    } else if (hour < 18) {
      greetingTitle = "Good Afternoon";
      greetingQuestion = "What's for lunch today?";
    }
    
    setGreeting({ title: greetingTitle, question: greetingQuestion });
  }, []);

  // Scroll restoration - handles both initial load (top) and returning from recipe (restore position)

  // Restore scroll position when returning from recipe
  useEffect(() => {
    console.log('🔥 INDEX USEFFECT - pathname changed to:', location.pathname);
    const savedScroll = sessionStorage.getItem('home_scroll');
    if (savedScroll) {
      console.log('🔄 Restoring scroll to:', savedScroll);
      setTimeout(() => {
        window.scrollTo(0, parseInt(savedScroll));
        sessionStorage.removeItem('home_scroll');
      }, 100);
    }
  }, [location.pathname]); // Only when pathname changes

  // Check if voice is supported
  useEffect(() => {
    const checkVoiceSupport = () => {
      const hasVoice = 'webkitSpeechRecognition' in window || 'SpeechRecognition' in window;
      setVoiceSupported(hasVoice);
    };
    checkVoiceSupport();
  }, []);

  // Cleanup voice recognition on unmount
  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        recognitionRef.current.stop();
        recognitionRef.current = null;
      }
    };
  }, []);

  const toggleVoiceSearch = () => {
    if (!voiceSupported) {
      toast({
        title: "Voice not supported",
        description: "Your device doesn't support voice search",
        variant: "destructive"
      });
      return;
    }

    if (isListening) {
      // Stop listening
      if (recognitionRef.current) {
        recognitionRef.current.stop();
        recognitionRef.current = null;
      }
      setIsListening(false);
    } else {
      // Start listening
      try {
        const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        const recognition = new SpeechRecognition();
        
        recognition.continuous = false;
        recognition.interimResults = false;
        recognition.lang = 'en-US';

        recognition.onstart = () => {
          setIsListening(true);
        };

        recognition.onresult = (event: any) => {
          const transcript = event.results[0][0].transcript;
          console.log('Voice input:', transcript);
          setSearchQuery(transcript);
          
          // Auto-search after voice input (search happens automatically via filterByIngredients)
          // No need for explicit handleSearch call since filtering is reactive
        };

        recognition.onerror = (event: any) => {
          console.error('Speech recognition error:', event.error);
          setIsListening(false);
          
          if (event.error === 'not-allowed') {
            toast({
              title: "Microphone access denied",
              description: "Please enable microphone permissions",
              variant: "destructive"
            });
          }
        };

        recognition.onend = () => {
          setIsListening(false);
        };

        recognition.start();
        recognitionRef.current = recognition;
        
        toast({
          title: "🎤 Listening...",
          description: "Say your ingredients",
        });
      } catch (error) {
        console.error('Voice search error:', error);
        setIsListening(false);
        toast({
          title: "Couldn't start voice search",
          description: "Please check microphone permissions",
          variant: "destructive"
        });
      }
    }
  };

  // Get featured/trending recipes (rotated daily)
  useEffect(() => {
    if (!isLoadingRecipes && allRecipes.length > 0) {
      // Create a seed based on today's date for consistent daily rotation
      const today = new Date();
      const dateSeed = `${today.getFullYear()}-${today.getMonth()}-${today.getDate()}`;
      
      // Simple hash function to create a seed from the date
      let seed = 0;
      for (let i = 0; i < dateSeed.length; i++) {
        seed = ((seed << 5) - seed) + dateSeed.charCodeAt(i);
        seed = seed & seed; // Convert to 32-bit integer
      }
      
      // Shuffle recipes using seeded random (changes daily)
      const shuffled = [...allRecipes].sort(() => {
        // Use seed to create pseudo-random but consistent shuffle
        seed = (seed * 9301 + 49297) % 233280;
        return (seed / 233280) - 0.5;
      });
      
      // Take first 6 from shuffled array
      const featured = shuffled.slice(0, 6);
      setFeaturedRecipes(featured);
      setLoading(false);
    } else if (!isLoadingRecipes) {
      setLoading(false);
    }
  }, [allRecipes, isLoadingRecipes]);

  // Format cook time - add " min" if it's just a number
  const formatCookTime = (cookTime: string | undefined): string => {
    if (!cookTime) return '';
    const trimmed = cookTime.trim();
    // If it's just a number, add " min"
    if (/^\d+$/.test(trimmed)) {
      return `${trimmed} min`;
    }
    // If it already has "min" or "minutes" or other text, return as is
    return trimmed;
  };

  // Filter recipes by ingredients when search query is entered (with word boundary matching)
  const filterByIngredients = (recipes: Recipe[], query: string): Recipe[] => {
    // Parse ingredients - split by comma OR space
    const rawIngredients = query.toLowerCase().includes(',') 
      ? query.toLowerCase().split(',')
      : query.toLowerCase().split(' ');
    
    // Clean up ingredients - remove empty strings and common words
    const stopWords = ['and', 'or', 'with', 'the', 'a', 'an', 'in'];
    const searchTerms = rawIngredients
      .map(i => i.trim())
      .filter(i => i.length > 2 && !stopWords.includes(i));
    
    if (searchTerms.length === 0) return recipes;

    // Filter recipes with WORD BOUNDARY matching - require ALL ingredients (AND logic)
    const filtered = recipes.filter(recipe => {
      // Get recipe name and ingredients as searchable text
      const recipeName = recipe.name?.toLowerCase() || '';
      const recipeIngredients = recipe.ingredients?.map((ing: any) => 
        ing?.item?.toLowerCase() || ''
      ).filter(Boolean).join(' ') || '';
      
      // Search in both name and ingredients
      const searchableText = `${recipeName} ${recipeIngredients}`;
      
      // Check if ALL of the user's ingredients match with word boundaries (AND logic)
      return searchTerms.every(ingredient => {
        // Use word boundary regex to avoid partial matches
        // \b ensures we match whole words only
        const regex = new RegExp(`\\b${ingredient.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        return regex.test(searchableText);
      });
    });

    // Sort results by relevance (recipes with more matching ingredients first)
    const sorted = filtered.sort((a, b) => {
      const aText = `${a.name} ${a.ingredients?.map((ing: any) => ing.item).join(' ')}`.toLowerCase();
      const bText = `${b.name} ${b.ingredients?.map((ing: any) => ing.item).join(' ')}`.toLowerCase();
      
      const aMatches = searchTerms.filter(term => {
        const regex = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        return regex.test(aText);
      }).length;
      
      const bMatches = searchTerms.filter(term => {
        const regex = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        return regex.test(bText);
      }).length;
      
      return bMatches - aMatches; // Higher matches first
    });

    return sorted;
  };

  // Filter recipes by ingredients when search query is entered (filters automatically as you type)
  // Apply additional filters (prep time, difficulty, dietary)
  const filteredRecipes = useMemo(() => {
    // Start with base search results (or all recipes if no search)
    const baseResults = searchQuery.trim()
      ? filterByIngredients(allRecipes, searchQuery)
      : allRecipes;

    let results = [...baseResults];

    // Filter by prep time
    if (filters.prepTime !== 'all') {
      results = results.filter(recipe => {
        const prepTime = recipe.prepTime ? parseInt(String(recipe.prepTime).replace(/\D/g, '')) : 0;
        if (filters.prepTime === '15') return prepTime <= 15;
        if (filters.prepTime === '30') return prepTime > 15 && prepTime <= 30;
        if (filters.prepTime === '45+') return prepTime > 30;
        return true;
      });
    }

    // Filter by difficulty
    if (filters.difficulty !== 'all') {
      results = results.filter(recipe => {
        const difficulty = (recipe.difficulty || '').toLowerCase();
        return difficulty === filters.difficulty.toLowerCase();
      });
    }

    // Filter by dietary restrictions
    if (filters.dietary.length > 0) {
      results = results.filter(recipe => {
        const tags = (recipe.tags || []).map(t => t.toLowerCase().replace(/\s+/g, '-').replace('glutenfree', 'gluten-free').replace('dairyfree', 'dairy-free'));

        // Check if recipe matches ALL selected dietary restrictions
        return filters.dietary.every(diet => {
          const normalizedDiet = diet.toLowerCase().replace(/\s+/g, '-');
          return tags.some(tag =>
            tag === normalizedDiet ||
            tag === normalizedDiet.replace('-', '') ||
            tag.includes(normalizedDiet) ||
            normalizedDiet.includes(tag)
          );
        });
      });
    }

    return results;
  }, [searchQuery, allRecipes, filters]);

  return (
    <div className="min-h-screen bg-[#faf8f3] text-[#20362d] pb-36">
      <header className="border-b border-[#e6e4da] bg-white/95">
        <div className="mx-auto flex max-w-[1240px] items-center justify-between gap-4 px-4 py-3 sm:px-8">
          <button type="button" onClick={() => { setSearchQuery(""); setSelectedRecipe(null); window.scrollTo(0, 0); }} className="flex items-center gap-2.5 text-left rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700" aria-label="QuickDish home">
            <img src="/logo.png" alt="" className="h-10 w-10 object-contain" />
            <span className="text-xl font-extrabold tracking-tight text-[#173e2e]">QuickDish<span className="text-[#b96b36]">.</span></span>
          </button>
          <div className="flex items-center gap-2 sm:gap-4">
            <button type="button" onClick={() => navigate('/generate')} className="hidden rounded-lg px-3 py-2 text-sm font-semibold text-[#365344] hover:bg-emerald-50 sm:block">Explore recipes</button>
            {!user && <button type="button" onClick={() => navigate('/auth')} className="rounded-full bg-[#174b37] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#23644b]">Sign in</button>}
            <button type="button" aria-label="Help and cooking tips" onClick={() => setShowHelp(true)} className="flex h-10 w-10 items-center justify-center rounded-full border border-[#dfe4dc] text-[#174b37] hover:bg-emerald-50"><HelpCircle size={20} /></button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1240px] px-4 pt-6 sm:px-8 sm:pt-10">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="mb-1 text-sm font-semibold text-[#597263]">{greeting.title}, {firstName}!</p>
            <h1 className="font-serif text-3xl font-bold leading-tight tracking-tight text-[#173e2e] sm:text-5xl">What's cooking today?</h1>
          </div>
          <p className="text-sm text-[#65766a] sm:text-base">{greeting.question}</p>
        </div>
        <section className="relative mb-6 overflow-hidden rounded-[1.75rem] bg-[#174b37] shadow-sm md:grid md:grid-cols-[1.2fr_0.8fr]" aria-label="Find a recipe">
          <div className="relative z-10 flex min-w-0 flex-col justify-center p-6 text-white sm:p-9 lg:p-12">
            <h2 className="mb-3 font-serif text-3xl font-bold leading-tight sm:text-4xl">Dinner starts with what you have.</h2>
            <p className="mb-6 max-w-lg text-sm leading-relaxed text-[#dbe9df] sm:text-base">Search for a dish or add the ingredients in your kitchen. Find a delicious recipe, or create something new with AI.</p>
            <div className="flex items-center gap-2 rounded-2xl bg-white p-2 text-[#173e2e] shadow-sm focus-within:ring-2 focus-within:ring-[#d9ae73]">
              <Search size={21} aria-hidden="true" className="ml-2 shrink-0 text-[#527361]" />
              <input type="search" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder="Try chicken, rice, or pasta…" aria-label="Search by recipe name or ingredients" className="min-w-0 flex-1 bg-transparent px-1 py-3 text-base text-[#173e2e] outline-none placeholder:text-[#73887c]" />
              {voiceSupported && <button type="button" aria-label={isListening ? 'Stop voice search' : 'Start voice search'} aria-pressed={isListening} onClick={toggleVoiceSearch} className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors ${isListening ? 'bg-red-100 text-red-700' : 'bg-[#edf4ee] text-[#174b37] hover:bg-emerald-100'}`}>{isListening ? <MicOff size={20} /> : <Mic size={20} />}</button>}
              {searchQuery.trim() && <button type="button" aria-label="Clear search" onClick={() => setSearchQuery("")} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[#174b37] hover:bg-[#edf4ee]"><X size={20} /></button>}
            </div>
            {isListening && <p role="status" className="mt-3 flex items-center gap-2 text-sm text-white"><span className="h-2 w-2 rounded-full bg-red-300 animate-pulse" />Listening… speak your ingredients</p>}
            {!searchQuery.trim() && <div className="mt-5 flex flex-wrap items-center gap-2"><span className="mr-1 text-xs font-semibold text-[#dbe9df]">Try:</span>{['Chicken', 'Pasta', 'Rice'].map((term) => <button type="button" key={term} onClick={() => setSearchQuery(term)} className="rounded-full border border-white/30 px-3 py-1.5 text-sm font-medium text-white hover:bg-white/15">{term}</button>)}</div>}
          </div>
          {featuredRecipes[0] && (featuredRecipes[0].imageUrl || featuredRecipes[0].image) ? <button type="button" onClick={() => setSelectedRecipe(featuredRecipes[0])} aria-label={`View ${featuredRecipes[0].name}`} className="relative hidden min-h-[330px] overflow-hidden text-left md:block"><img src={getRecipeImage(featuredRecipes[0], import.meta.env.DEV)} alt={featuredRecipes[0].name} className="absolute inset-0 h-full w-full object-cover" /><div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent p-7 pt-20"><p className="text-xs font-semibold uppercase tracking-wide text-white/90">Today's inspiration</p><p className="mt-1 text-xl font-bold text-white">{featuredRecipes[0].name}</p></div></button> : <div aria-hidden="true" className="hidden min-h-[330px] bg-gradient-to-br from-[#426d51] to-[#d6ab69] md:block" />}
        </section>
        {!searchQuery.trim() && <section aria-label="Quick actions" className="mb-9 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {[{ icon: Sparkles, title: 'Explore recipes', description: 'Discover something delicious', path: '/generate' }, { icon: CalendarDays, title: 'Plan your meals', description: 'Organize your week', path: '/saved' }, { icon: ShoppingCart, title: 'Shopping list', description: 'Keep groceries organized', path: '/shopping' }].map(({ icon: Icon, title, description, path }) => <button type="button" key={path} onClick={() => navigate(path)} className="flex min-w-0 items-center gap-3 rounded-2xl border border-[#e8e3d8] bg-white p-4 text-left transition hover:border-[#a3bcaa] hover:shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700"><span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#eaf1e8] text-[#174b37]"><Icon size={22} /></span><span className="min-w-0 flex-1"><span className="block text-sm font-bold text-[#173e2e]">{title}</span><span className="block text-xs leading-relaxed text-[#65766a]">{description}</span></span><ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-[#71917d]" /></button>)}
        </section>}

      {/* Search Results or Trending Recipes */}
      {searchQuery.trim() ? (
        <div className="mb-9">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-2">
              <Search className="text-[#047857]" size={24} />
              <h2 className="text-2xl font-bold text-gray-900">
                Recipes with: {searchQuery}
              </h2>
            </div>
            <button
              onClick={() => {
                setSearchQuery("");
                setFilters({ prepTime: 'all', difficulty: 'all', dietary: [] });
                setShowFilters(false);
              }}
              className="text-[#047857] font-semibold text-sm hover:text-[#065f46]"
            >
              Clear Search & Filters
            </button>
          </div>

          {/* Filter Toggle Button */}
          {filteredRecipes.length > 0 && (
            <div className="mb-6">
              <div className="flex items-center gap-4 mb-3">
                <button
                  onClick={() => setShowFilters(!showFilters)}
                  className="flex items-center gap-2 text-sm font-semibold text-[#047857]"
                >
                  <span>🔍</span>
                  <span>Refine Results</span>
                  <span className="text-xs">{showFilters ? '▲' : '▼'}</span>
                </button>

                {/* Show active filters */}
                {filters.dietary.length > 0 && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-gray-500">Active:</span>
                    <div className="flex gap-1">
                      {filters.dietary.map(diet => (
                        <span key={diet} className="px-2 py-1 bg-[#047857] text-white text-xs rounded-full">
                          {diet.replace('-', ' ')}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Filter Chips - Collapsible */}
              {showFilters && (
                <div className="bg-white rounded-xl p-4 shadow-sm border border-gray-200 space-y-4">
                  {/* Prep Time Filter */}
                  <div>
                    <label className="text-xs font-semibold text-gray-700 mb-2 block">PREP TIME</label>
                    <div className="flex flex-wrap gap-2">
                      {['all', '15', '30', '45+'].map((time) => (
                        <button
                          key={time}
                          onClick={() => setFilters({...filters, prepTime: time})}
                          className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                            filters.prepTime === time
                              ? 'bg-[#047857] text-white'
                              : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                          }`}
                        >
                          {time === 'all' ? 'Any' : `${time} min`}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Difficulty Filter */}
                  <div>
                    <label className="text-xs font-semibold text-gray-700 mb-2 block">DIFFICULTY</label>
                    <div className="flex flex-wrap gap-2">
                      {['all', 'easy', 'medium', 'hard'].map((level) => (
                        <button
                          key={level}
                          onClick={() => setFilters({...filters, difficulty: level})}
                          className={`px-4 py-2 rounded-lg text-sm font-medium capitalize transition-colors ${
                            filters.difficulty === level
                              ? 'bg-[#047857] text-white'
                              : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                          }`}
                        >
                          {level === 'all' ? 'Any' : level}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Dietary Filter */}
                  <div>
                    <label className="text-xs font-semibold text-gray-700 mb-2 block">DIETARY</label>
                    <div className="flex flex-wrap gap-2">
                      {['Vegan', 'Vegetarian', 'Gluten-Free', 'Dairy-Free', 'Keto'].map((diet) => {
                        const isSelected = filters.dietary.includes(diet.toLowerCase());
                        return (
                          <button
                            key={diet}
                            onClick={() => {
                              if (isSelected) {
                                setFilters({
                                  ...filters,
                                  dietary: filters.dietary.filter(d => d !== diet.toLowerCase())
                                });
                              } else {
                                setFilters({
                                  ...filters,
                                  dietary: [...filters.dietary, diet.toLowerCase()]
                                });
                              }
                            }}
                            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                              isSelected
                                ? 'bg-[#047857] text-white'
                                : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                            }`}
                          >
                            {diet}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Clear Filters */}
                  <div className="flex gap-3 pt-2 border-t border-gray-200">
                    <button
                      onClick={() => setFilters({ prepTime: 'all', difficulty: 'all', dietary: [] })}
                      className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 text-sm font-medium rounded-lg transition-colors"
                    >
                      Clear All Filters
                    </button>

                    <button
                      onClick={() => setShowFilters(false)}
                      className="px-4 py-2 bg-[#047857] hover:bg-[#065f46] text-white text-sm font-medium rounded-lg transition-colors"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {isLoadingRecipes ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-5">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <div key={i} className="bg-gray-200 rounded-2xl h-48 animate-pulse" />
              ))}
            </div>
          ) : filteredRecipes.length > 0 ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-5">
                {filteredRecipes.map((recipe) => (
                <div
                  key={recipe.id}
                  onMouseDown={() => {
                    console.log('🔵 MOUSEDOWN - scroll:', window.scrollY);
                  }}
                  onClick={() => setSelectedRecipe(recipe)}
                  className="bg-white rounded-2xl overflow-hidden border border-[#e8e3d8] hover:border-[#a3bcaa] shadow-sm hover:shadow-md transition-all cursor-pointer"
                >
                  <div className="relative aspect-[4/3] bg-[#ecf1e9] flex items-center justify-center overflow-hidden rounded-t-2xl">
                    {recipe.imageUrl || recipe.image ? (
                      <img
                        src={getRecipeImage(recipe, import.meta.env.DEV)}
                        alt={recipe.name}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full bg-gradient-to-br from-emerald-400 to-teal-500 flex items-center justify-center">
                        <span className="text-4xl">🍽️</span>
                      </div>
                    )}
                    {/* Heart Save Button */}
                    <button
                      type="button"
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (isSaved(recipe.id)) {
                          await unsaveRecipe(recipe.id);
                        } else {
                          await saveRecipe(recipe.id);
                        }
                      }}
                      aria-label={`${isSaved(recipe.id) ? 'Remove' : 'Save'} ${recipe.name} to favorites`}
                      className="absolute top-2 right-2 w-8 h-8 rounded-full bg-white/90 backdrop-blur-sm flex items-center justify-center hover:scale-110 transition-transform z-10"
                    >
                      <Heart className={`w-4 h-4 ${isSaved(recipe.id) ? 'fill-red-500 text-red-500' : 'text-black'}`} />
                    </button>
                    {recipe.cookTime && (
                      <div className="absolute bottom-2 right-2 bg-black/70 text-white text-xs px-2 py-1 rounded-full flex items-center gap-1">
                        ⏰ {formatCookTime(recipe.cookTime)}
                      </div>
                    )}
                  </div>
                  <div className="p-3 sm:p-4">
                    <h3 className="font-bold text-sm sm:text-base text-[#173e2e] line-clamp-2 text-left">
                      {recipe.name}
                    </h3>
                    {recipe.cuisine && (
                      <p className="text-xs text-gray-500 mt-1">{recipe.cuisine}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-12">
              <p className="text-gray-500 mb-4">No recipes found with those ingredients.</p>
              <button
                onClick={() => setShowAiPrompt(true)}
                className="bg-gradient-to-r from-[#047857] to-[#065f46] text-white px-6 py-2.5 rounded-xl font-semibold hover:shadow-lg transition-all text-sm"
              >
                Generate Recipe with AI →
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="mb-9">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-2">
              <TrendingUp className="text-[#047857]" size={24} />
              <h2 className="font-serif text-2xl sm:text-3xl font-bold text-[#173e2e]">Trending Now</h2>
            </div>
            <button
              onClick={() => navigate('/generate')}
              className="text-[#047857] font-semibold text-sm hover:text-[#065f46]"
            >
              View All →
            </button>
          </div>

          {loading ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-5">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <div key={i} className="bg-gray-200 rounded-2xl h-48 animate-pulse" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-5">
              {featuredRecipes.map((recipe) => (
                <div
                  key={recipe.id}
                  onClick={() => setSelectedRecipe(recipe)}
                  className="bg-white rounded-2xl overflow-hidden border border-[#e8e3d8] hover:border-[#a3bcaa] shadow-sm hover:shadow-md transition-all cursor-pointer"
                >
                  <div className="relative aspect-[4/3] bg-[#ecf1e9] flex items-center justify-center overflow-hidden rounded-t-2xl">
                    {recipe.imageUrl || recipe.image ? (
                      <img
                        src={getRecipeImage(recipe, import.meta.env.DEV)}
                        alt={recipe.name}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full bg-gradient-to-br from-emerald-400 to-teal-500 flex items-center justify-center">
                        <span className="text-4xl">🍽️</span>
                      </div>
                    )}
                    {/* Heart Save Button */}
                    <button
                      type="button"
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (isSaved(recipe.id)) {
                          await unsaveRecipe(recipe.id);
                        } else {
                          await saveRecipe(recipe.id);
                        }
                      }}
                      aria-label={`${isSaved(recipe.id) ? 'Remove' : 'Save'} ${recipe.name} to favorites`}
                      className="absolute top-2 right-2 w-8 h-8 rounded-full bg-white/90 backdrop-blur-sm flex items-center justify-center hover:scale-110 transition-transform z-10"
                    >
                      <Heart className={`w-4 h-4 ${isSaved(recipe.id) ? 'fill-red-500 text-red-500' : 'text-black'}`} />
                    </button>
                    {recipe.cookTime && (
                      <div className="absolute bottom-2 right-2 bg-black/70 text-white text-xs px-2 py-1 rounded-full flex items-center gap-1">
                        ⏰ {formatCookTime(recipe.cookTime)}
                      </div>
                    )}
                  </div>
                  <div className="p-3 sm:p-4">
                    <h3 className="font-bold text-sm sm:text-base text-[#173e2e] line-clamp-2 text-left">
                      {recipe.name}
                    </h3>
                    {recipe.cuisine && (
                      <p className="text-xs text-gray-500 mt-1">{recipe.cuisine}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* AI Generation Prompt - Show when button clicked */}
      {showAiPrompt && (
        <div className="mb-9">
          <Suspense fallback={<div className="text-center py-8">Loading AI generator...</div>}>
            <AiGenerationPrompt
              searchTerm={searchQuery}
              onRecipeGenerated={(recipe) => {
                setSelectedRecipe(recipe);
                setShowAiPrompt(false);
                setSearchQuery("");
              }}
            />
          </Suspense>
        </div>
      )}

      </main>

      {/* Help Modal */}
      {showHelp && (
        <div 
          className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-6"
          onClick={() => setShowHelp(false)}
        >
          <div 
            className="bg-white rounded-2xl max-w-lg w-full max-h-[85vh] overflow-y-auto p-6 pb-24"
            style={{ marginTop: '-5%' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <h2 className="text-2xl font-bold text-gray-900">Help & Tips</h2>
              <button
                onClick={() => setShowHelp(false)}
                className="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 flex items-center justify-center transition-colors"
              >
                <X size={18} className="text-gray-700" />
              </button>
            </div>
            
            <div className="space-y-6">
              {/* Search */}
              <div>
                <h3 className="text-lg font-bold text-gray-900 mb-2 flex items-center gap-2">
                  🔍 SEARCH
                </h3>
                <p className="text-sm text-gray-600">
                  Type ingredients to find matching recipes. If nothing matches, we'll create a custom AI recipe for you. Separate multiple ingredients with commas.
                </p>
              </div>

              {/* Save Recipes */}
              <div>
                <h3 className="text-lg font-bold text-gray-900 mb-2 flex items-center gap-2">
                  ❤️ SAVE RECIPES
                </h3>
                <p className="text-sm text-gray-600">
                  Tap the heart icon on any recipe to save it. Find all your favorites under 'My Kitchen' → 'Saved Recipes'.
                </p>
              </div>

              {/* Meal Planning */}
              <div>
                <h3 className="text-lg font-bold text-gray-900 mb-2 flex items-center gap-2">
                  📅 MEAL PLANNING
                </h3>
                <p className="text-sm text-gray-600">
                  Use Meal Plans to organize your week. Drag recipes to specific days and auto-generate shopping lists.
                </p>
              </div>

              {/* Pantry */}
              <div>
                <h3 className="text-lg font-bold text-gray-900 mb-2 flex items-center gap-2">
                  🥫 PANTRY
                </h3>
                <p className="text-sm text-gray-600">
                  Add items manually or scan the barcode on any ingredient. We'll track what you have so you don't buy duplicates.
                </p>
              </div>

              {/* Shopping */}
              <div>
                <h3 className="text-lg font-bold text-gray-900 mb-2 flex items-center gap-2">
                  🛒 SHOPPING
                </h3>
                <p className="text-sm text-gray-600">
                  Generate shopping lists from meal plans. Shop through Instacart in-app or use our list at the store - check off items as you go.
                </p>
              </div>

              {/* Voice Control */}
              <div>
                <h3 className="text-lg font-bold text-gray-900 mb-2 flex items-center gap-2">
                  🎤 VOICE CONTROL
                </h3>
                <p className="text-sm text-gray-600">
                  In Cooking Mode, say 'Quick Dish Next' or 'Quick Dish Repeat'. Perfect when your hands are messy!
                </p>
              </div>

              {/* AI Recipes */}
              <div>
                <h3 className="text-lg font-bold text-gray-900 mb-2 flex items-center gap-2">
                  ✨ AI RECIPES
                </h3>
                <p className="text-sm text-gray-600">
                  Can't find what you want? Just search your ingredients - if we don't have a match, AI creates a recipe automatically.
                </p>
              </div>

              {/* Cooking Mode */}
              <div className="mb-6">
                <h3 className="text-lg font-bold text-gray-900 mb-2 flex items-center gap-2">
                  ⏱️ COOKING MODE
                </h3>
                <p className="text-sm text-gray-600">
                  Timers auto-detect from recipe steps. Enable voice control for hands-free cooking. If your phone keeps beeping, find your sound notifications and turn them down, so you only hear the voice speaking.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Recipe modal */}
      {selectedRecipe && (
        <div className="fixed inset-0 z-50 bg-white overflow-y-auto animate-slide-up pb-32">
          <RecipeDetail 
            recipe={selectedRecipe}
            onClose={() => setSelectedRecipe(null)}
          />
        </div>
      )}

      <BottomNav />
    </div>
  );
};

export default Index;
