import { Button } from './ui/button';
import { Dialog } from './ui/dialog';

interface LoginPlaceholderModalProps {
  open: boolean;
  onClose: () => void;
}

export function LoginPlaceholderModal({
  open,
  onClose,
}: LoginPlaceholderModalProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Account sign-in coming soon"
      description="RouteWise Bengaluru will integrate Supabase Auth in a future milestone."
    >
      <div className="space-y-4 text-sm text-slate-600">
        <p>
          In Milestone 01, all journey planning features are open without an
          account. Once Supabase Auth and database persistence are connected,
          signing in will unlock:
        </p>
        <ul className="space-y-2 border-t border-[#F1F5F7] pt-3 text-slate-700">
          <li>Saved frequent routes and favourite BMTC stops or Metro stations</li>
          <li>Personal commute preferences (maximum walking distance and default sorting)</li>
          <li>Synced journey history across desktop and mobile</li>
        </ul>
        <div className="flex justify-end pt-2">
          <Button variant="primary" onClick={onClose}>
            Continue planning
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
