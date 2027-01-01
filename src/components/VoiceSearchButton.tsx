import { Mic, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useVoiceSearch } from "@/hooks/useVoiceSearch";

interface VoiceSearchButtonProps {
  onTranscript: (text: string) => void;
  onSearchTrigger?: (text?: string) => void;
  variant?: "default" | "ghost";
  size?: "default" | "sm" | "lg" | "icon";
  className?: string;
}

export const VoiceSearchButton = ({ 
  onTranscript, 
  onSearchTrigger,
  variant = "ghost",
  size = "icon",
  className = ""
}: VoiceSearchButtonProps) => {
  const { isListening, isSupported, startListening, stopListening } = useVoiceSearch(
    onTranscript, text => onSearchTrigger?.(text)
  );

  if (!isSupported) {
    return null; // Hide button if browser doesn't support speech recognition
  }

  const handleClick = () => {
    if (isListening) {
      stopListening();
    } else {
      void startListening();
    }
  };

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      onClick={handleClick}
      className={`transition-all ${
        isListening 
          ? 'text-primary animate-pulse' 
          : 'text-muted-foreground hover:text-primary'
      } ${className}`}
      title={isListening ? "Stop voice search" : "Voice search"}
      aria-label={isListening ? "Stop voice search" : "Voice search"}
      aria-pressed={isListening}
    >
      {isListening ? (
        <Loader2 className="w-5 h-5 animate-spin" />
      ) : (
        <Mic className="w-5 h-5" />
      )}
    </Button>
  );
};
