import { useState, useCallback, useEffect, useRef } from 'react';
import type { PluginListenerHandle } from '@capacitor/core';
import type { SpeechRecognitionPlugin } from '@capacitor-community/speech-recognition';
import { useToast } from '@/hooks/use-toast';

type SpeechResult = { isFinal: boolean; 0?: { transcript?: string } };
interface WebRecognition {
  continuous: boolean; interimResults: boolean; lang: string;
  onresult: ((event: {results: ArrayLike<SpeechResult>}) => void) | null;
  onerror: ((event: {error: string}) => void) | null;
  onend: (() => void) | null;
  start(): void; abort(): void;
}
type BrowserSpeech = Window & { SpeechRecognition?: new () => WebRecognition; webkitSpeechRecognition?: new () => WebRecognition };
const webConstructor = () => (window as BrowserSpeech).SpeechRecognition ?? (window as BrowserSpeech).webkitSpeechRecognition;
type Run = {
  open: boolean; latest: string; web: WebRecognition | null; native: SpeechRecognitionPlugin | null;
  nativeStarted: boolean; handles: PluginListenerHandle[]; setup: Promise<void>;
  cap: ReturnType<typeof setTimeout> | null; silence: ReturnType<typeof setTimeout> | null;
};
// The native plugin is global, not per React component. Don't overlap permission/start/stop across instances.
let microphoneOwner: Run | null = null;
const stopNative = async (run: Run) => {
  try { if (run.nativeStarted) await run.native?.stop(); } catch { /* Best effort; no transcript is emitted after close. */ }
  await run.setup.catch(() => undefined);
  await Promise.allSettled(run.handles.splice(0).map(handle => handle.remove()));
  if (microphoneOwner === run) microphoneOwner = null;
};
export function useVoiceSearch(onTranscript: (text: string) => void, onComplete?: (text: string) => void) {
  const { toast } = useToast();
  const [isListening, setListening] = useState(false);
  const [platform, setPlatform] = useState<'web' | 'native' | null>(null);
  const active = useRef(false);
  const currentRun = useRef<Run | null>(null);
  const callback = useRef({ onTranscript, onComplete, toast });
  callback.current = { onTranscript, onComplete, toast };
  const finish = useCallback((run: Run, commit: boolean) => {
    if (!run.open) return;
    run.open = false;
    if (run.cap) clearTimeout(run.cap);
    if (run.silence) clearTimeout(run.silence);
    if (run.web) {
      run.web.onresult = null; run.web.onerror = null; run.web.onend = null;
      try { run.web.abort(); } catch { /* Already ended. */ }
    }
    if (run.native || !run.web) void stopNative(run);
    else if (microphoneOwner === run) microphoneOwner = null;
    if (currentRun.current === run) {
      currentRun.current = null;
      if (active.current) {
        setListening(false);
        if (commit && run.latest) callback.current.onComplete?.(run.latest);
      }
    }
  }, []);
  useEffect(() => {
    active.current = true;
    let cancelled = false;
    const detect = async () => {
      try {
        const { Capacitor } = await import('@capacitor/core');
        if (Capacitor.isNativePlatform()) {
          const { SpeechRecognition } = await import('@capacitor-community/speech-recognition');
          const result = await SpeechRecognition.available();
          if (!cancelled) setPlatform(result.available ? 'native' : null);
          return;
        }
      } catch { /* Browser fallback only if supported. */ }
      if (!cancelled) setPlatform(webConstructor() ? 'web' : null);
    };
    void detect();
    return () => { cancelled = true; active.current = false; if (currentRun.current) finish(currentRun.current, false); };
  }, [finish]);
  const stopListening = useCallback(() => { if (currentRun.current) finish(currentRun.current, true); }, [finish]);
  const startListening = useCallback(async () => {
    if (!active.current || !platform || currentRun.current) return;
    if (microphoneOwner) { callback.current.toast({ title: 'Voice search is still stopping', description: 'Please try again in a moment.' }); return; }
    const run: Run = {open: true, latest: '', web: null, native: null, nativeStarted: false, handles: [], setup: Promise.resolve(), cap: null, silence: null};
    // Acquire before any permission prompt or asynchronous import.
    currentRun.current = run; microphoneOwner = run; setListening(true);
    const valid = () => active.current && currentRun.current === run && run.open;
    const publish = (value: string) => {
      if (!valid()) return;
      const text = value.trim();
      if (!text || text === run.latest) return;
      run.latest = text; callback.current.onTranscript(text);
    };
    const error = (description: string) => {
      if (!valid()) return;
      callback.current.toast({ title: 'Voice search unavailable', description }); finish(run, false);
    };
    const cap = () => { run.cap = setTimeout(() => finish(run, true), 12000); };
    if (platform === 'web') {
      try {
        const Recognition = webConstructor(); if (!Recognition) throw new Error('Unsupported');
        const recognition = new Recognition(); run.web = recognition;
        recognition.continuous = false; recognition.interimResults = true; recognition.lang = 'en-US';
        recognition.onresult = event => publish(Array.from(event.results).map(result => result[0]?.transcript ?? '').join(' '));
        recognition.onend = () => finish(run, true);
        recognition.onerror = event => { if (event.error === 'no-speech' || event.error === 'aborted') finish(run, false); else error(event.error === 'not-allowed' ? 'Microphone permission denied. You can still search by typing.' : 'Please try again.'); };
        cap(); recognition.start();
      } catch { error('Unable to start voice recognition.'); }
      return;
    }
    run.setup = (async () => {
      try {
        const { SpeechRecognition } = await import('@capacitor-community/speech-recognition');
        if (!valid()) return;
        run.native = SpeechRecognition;
        const permission = await SpeechRecognition.requestPermissions();
        if (!valid()) return;
        if (permission.speechRecognition !== 'granted') { error('Microphone permission is required. You can still search by typing.'); return; }
        const partial = await SpeechRecognition.addListener('partialResults', ({ matches }) => {
          if (!valid() || !matches?.[0]) return;
          publish(matches[0]);
          if (run.silence) clearTimeout(run.silence);
          run.silence = setTimeout(() => finish(run, true), 2000);
        });
        if (!valid()) { await partial.remove(); return; } run.handles.push(partial);
        const listener = await SpeechRecognition.addListener('listeningState', ({status}) => { if (status === 'stopped') finish(run, true); });
        if (!valid()) { await listener.remove(); return; } run.handles.push(listener);
        cap(); run.nativeStarted = true;
        void SpeechRecognition.start({ language: 'en-US', maxResults: 1, partialResults: true, popup: false }).then(result => {
          if (result.matches?.[0]) publish(result.matches[0]);
        }).catch(() => error('Unable to start voice recognition.'));
      } catch { error('Unable to start voice recognition.'); }
    })();
    await run.setup;
  }, [platform, finish]);
  return { isListening, isSupported: platform !== null, startListening, stopListening };
}
