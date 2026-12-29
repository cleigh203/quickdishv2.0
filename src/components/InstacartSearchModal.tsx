import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { InstacartItem } from "@/hooks/useInstacart";

interface InstacartSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAddToShoppingList?: (item: InstacartItem) => void;
}

// The legacy direct retailer integration was a placeholder. Keep this component
// compatible for any callers, and direct customers to the supported shopping flow.
export const InstacartSearchModal = ({ isOpen, onClose }: InstacartSearchModalProps) => (
  <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Shop with Instacart</DialogTitle>
        <DialogDescription>Live product search is unavailable. Add ingredients to your QuickDish shopping list, then open its Instacart link to choose products, review prices and check out on Instacart.</DialogDescription>
      </DialogHeader>
      <Button onClick={onClose}>Back to QuickDish</Button>
    </DialogContent>
  </Dialog>
);
