import { useEffect, useRef, useState } from "react";
import { Html5Qrcode, Html5QrcodeSupportedFormats } from "html5-qrcode";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Camera, X, AlertCircle } from "lucide-react";

interface BarcodeScannerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onScan: (barcode: string) => void;
  onError?: () => void;
}

export const BarcodeScanner = ({ open, onOpenChange, onScan, onError }: BarcodeScannerProps) => {
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string>("");
  const scannerIdRef = useRef("barcode-scanner-" + Date.now());
  const acceptingRef = useRef(false);
  const callbacksRef = useRef({ onScan, onOpenChange, onError });
  callbacksRef.current = { onScan, onOpenChange, onError };

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    let accepted = false;
    let started = false;
    let scanner: Html5Qrcode | null = null;
    let stopping: Promise<void> | null = null;
    acceptingRef.current = true;
    setScanning(false);
    setError("");

    const releaseCamera = async () => {
      if (!scanner || !started) return;
      if (stopping) return stopping;
      const instance = scanner;
      stopping = (async () => {
        try { await instance.stop(); } catch { /* already stopped */ }
        try { instance.clear(); } catch { /* view may already be closed */ }
        started = false;
      })();
      return stopping;
    };

    const start = async () => {
      if (disposed) return;
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Camera access is unavailable in this browser. Enter the barcode manually.');
        }
        scanner = new Html5Qrcode(scannerIdRef.current, {
          formatsToSupport: [Html5QrcodeSupportedFormats.EAN_13, Html5QrcodeSupportedFormats.EAN_8, Html5QrcodeSupportedFormats.UPC_A, Html5QrcodeSupportedFormats.UPC_E, Html5QrcodeSupportedFormats.CODE_128, Html5QrcodeSupportedFormats.ITF],
          verbose: false,
        });
        await scanner.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: (w, h) => ({ width: Math.floor(w * 0.85), height: Math.max(40, Math.floor(h * 0.45)) }) },
          (decodedText) => {
            const barcode = decodedText.trim();
            if (disposed || accepted || !acceptingRef.current || !/^\d{6,14}$/.test(barcode)) return;
            accepted = true;
            acceptingRef.current = false;
            try { navigator.vibrate?.(100); } catch { /* optional feedback */ }
            callbacksRef.current.onScan(barcode);
            callbacksRef.current.onOpenChange(false);
            void releaseCamera();
          },
          () => { /* No barcode yet; keep scanning. */ }
        );
        started = true;
        if (disposed || accepted || !acceptingRef.current) {
          await releaseCamera();
        } else {
          setScanning(true);
        }
      } catch (err: unknown) {
        if (disposed || accepted) return;
        setScanning(false);
        const message = err instanceof Error ? err.message + ' ' + err.name : String(err ?? '');
        setError(/permission|notallowed|denied/i.test(message)
          ? 'Camera permission was denied. You can enter the barcode manually.'
          : 'Camera could not start. You can enter the barcode manually.');
      }
    };
    const frame = requestAnimationFrame(() => { void start(); });
    return () => {
      disposed = true;
      acceptingRef.current = false;
      cancelAnimationFrame(frame);
      void releaseCamera();
    };
  }, [open]);

  const handleManualEntry = () => {
    acceptingRef.current = false;
    onOpenChange(false);
    onError?.();
  };

  const handleClose = () => {
    acceptingRef.current = false;
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Camera className="w-5 h-5" />
            Scan Barcode
          </DialogTitle>
          <DialogDescription>
            Use your camera to scan a product barcode
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Scanner View */}
          <div className="relative">
            <div
              id={scannerIdRef.current}
              className="rounded-lg overflow-hidden border-2 border-primary/20"
              style={{ minHeight: "250px" }}
            />
            {!scanning && !error && (
              <div className="absolute inset-0 flex items-center justify-center bg-background/80">
                <div className="text-center">
                  <Camera className="w-12 h-12 text-muted-foreground mx-auto mb-2" />
                  <p className="text-sm text-muted-foreground">Starting camera...</p>
                </div>
              </div>
            )}
          </div>

          {/* Error message */}
          {error && (
            <div className="p-3 rounded-lg bg-destructive/10 border border-destructive/20 flex items-start gap-2">
              <AlertCircle className="h-4 w-4 text-destructive mt-0.5" />
              <p className="text-sm text-destructive">{error}</p>
            </div>
          )}

          {/* Instructions */}
          {scanning && !error && (
            <p className="text-sm text-center text-muted-foreground">
              Align the product barcode inside the scan area
            </p>
          )}

          {/* Action buttons */}
          <div className="flex gap-3">
            <Button variant="outline" onClick={handleClose} className="flex-1">
              <X className="w-4 h-4 mr-2" />
              Cancel
            </Button>
            <Button variant="secondary" onClick={handleManualEntry} className="flex-1">
              Enter Manually
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
