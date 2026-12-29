import { useState, useCallback, useEffect, useRef } from 'react';
import { useToast } from '@/hooks/use-toast';

export const useVoiceSearch = (onTranscript: (text: string) => void) => {
  const { toast } = useToast();
  const [isListening, setIsListening] = useState(false);
  const [isSupported, setIsSupported] = useState(false);
  const [isNative, setIsNative] = useState(false);
  const recognitionRef = useRef<any>(null);
  const nativeListenersRef = useRef<any[]>([]);
  const nativeActiveRef = useRef(false);
  const nativeCapRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inactivityTimerRef = useRef<any>(null);
  const lastHeardAtRef = useRef<number>(0);

  useEffect(() => {
    const checkPlatform = async () => {
      try {
        const { Capacitor } = await import('@capacitor/core');
        const native = Capacitor.isNativePlatform();
        setIsNative(native);
        
        if (native) {
          // Check native speech recognition
          try {
            const { SpeechRecognition } = await import('@capacitor-community/speech-recognition');
            const { available } = await SpeechRecognition.available();
            setIsSupported(available);
          } catch (error) {
            console.log('Native speech recognition not available');
            setIsSupported(false);
          }
        } else {
          // Check web speech recognition
          const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
          setIsSupported(!!SpeechRecognition);
        }
      } catch (error) {
        // Web mode, check browser support
        const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        setIsSupported(!!SpeechRecognition);
        setIsNative(false);
      }
    };

    checkPlatform();
  }, []);

  const startListening = useCallback(async () => {
    if (!isSupported) {
      toast({
        title: "Not supported",
        description: "Voice recognition is not available on this device",
      });
      return;
    }

    try {
      if (isNative) {
        // Native platform - use Capacitor plugin
        const { SpeechRecognition } = await import('@capacitor-community/speech-recognition');
        
        if (nativeActiveRef.current) return;
        const permission = await SpeechRecognition.requestPermissions();
        if (permission.speechRecognition !== 'granted') {
          toast({ title: 'Microphone permission is required', description: 'You can still search by typing.' });
          return;
        }
        if (nativeActiveRef.current) return;
        nativeActiveRef.current = true;
        await Promise.allSettled(nativeListenersRef.current.splice(0).map((listener) => listener.remove()));
        const restartInactivity = () => {
          if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
          inactivityTimerRef.current = setTimeout(() => { void stopListening(); }, 2000);
        };
        nativeListenersRef.current.push(await SpeechRecognition.addListener('partialResults', (data) => {
          if (nativeActiveRef.current && data.matches?.[0]) {
            onTranscript(data.matches[0]);
            restartInactivity();
          }
        }));
        nativeListenersRef.current.push(await SpeechRecognition.addListener('listeningState', ({ status }) => {
          if (status === 'stopped') {
            nativeActiveRef.current = false;
            setIsListening(false);
            if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
            if (nativeCapRef.current) clearTimeout(nativeCapRef.current);
            void Promise.allSettled(nativeListenersRef.current.splice(0).map((listener) => listener.remove()));
          }
        }));
        setIsListening(true);
        nativeCapRef.current = setTimeout(() => { void stopListening(); }, 6000);
        const result = await SpeechRecognition.start({
          language: 'en-US',
          maxResults: 1,
          partialResults: true,
          popup: false,
        });
        if (nativeActiveRef.current && result.matches?.[0]) onTranscript(result.matches[0]);
      } else {
        // Web platform - use Web Speech API
        const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        const recognition = new SpeechRecognition();
        
        recognition.continuous = false; // Stop automatically when user finishes speaking
        recognition.interimResults = true; // Show real-time transcription
        recognition.lang = 'en-US';

        // Use a ref to store final transcript so it's accessible in onend
        const finalTranscriptRef = { current: '' };

        recognition.onresult = (event: any) => {
          let interimTranscript = '';
          let newFinalTranscript = '';
          
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const transcript = event.results[i][0].transcript;
            if (event.results[i].isFinal) {
              newFinalTranscript += transcript + ' ';
              finalTranscriptRef.current = newFinalTranscript.trim(); // Update final transcript
            } else {
              interimTranscript += transcript;
            }
          }
          
          // Send the transcript (prefer final, fallback to interim)
          const currentTranscript = finalTranscriptRef.current || interimTranscript;
          if (currentTranscript) {
            onTranscript(currentTranscript);
          }
        };

        recognition.onerror = (event: any) => {
          console.error('Speech recognition error:', event.error);
          if (event.error === 'no-speech') {
            // User didn't speak - this is okay, just stop
            setIsListening(false);
          } else {
            setIsListening(false);
            toast({
              title: "Voice recognition error",
              description: event.error === 'not-allowed' 
                ? "Microphone permission denied" 
                : "Please try again",
              variant: "destructive"
            });
          }
        };

        recognition.onend = () => {
          setIsListening(false);
          // Ensure final transcript is sent if we have it
          if (finalTranscriptRef.current.trim()) {
            onTranscript(finalTranscriptRef.current.trim());
            // Clear finalTranscript after sending
            finalTranscriptRef.current = '';
          }
        };

        recognition.start();
        recognitionRef.current = recognition;
        setIsListening(true);
      }
    } catch (error) {
      if (isNative && nativeActiveRef.current) void stopListening();
      console.error('Error starting voice recognition:', error);
      toast({
        title: "Error",
        description: "Failed to start voice recognition",
      });
      setIsListening(false);
    }
  }, [isSupported, isNative, onTranscript, toast]);

  const stopListening = useCallback(async () => {
    try {
      if (isNative) {
        nativeActiveRef.current = false;
        if (nativeCapRef.current) clearTimeout(nativeCapRef.current);
        nativeCapRef.current = null;
        if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
        inactivityTimerRef.current = null;
        await Promise.allSettled(nativeListenersRef.current.splice(0).map((listener) => listener.remove()));
        const { SpeechRecognition } = await import('@capacitor-community/speech-recognition');
        await SpeechRecognition.stop();
      } else if (recognitionRef.current) {
        recognitionRef.current.stop();
        recognitionRef.current = null;
      }
      if (inactivityTimerRef.current) {
        clearTimeout(inactivityTimerRef.current);
        inactivityTimerRef.current = null;
      }
    } catch (error) {
      console.error('Error stopping voice recognition:', error);
    }
    setIsListening(false);
  }, [isNative]);

  return {
    isListening,
    isSupported,
    startListening,
    stopListening,
  };
};
