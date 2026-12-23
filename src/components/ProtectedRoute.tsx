import { Navigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';

interface ProtectedRouteProps {
  children: React.ReactNode;
  allowGuest?: boolean;
}

export const ProtectedRoute = ({ children, allowGuest = false }: ProtectedRouteProps) => {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div role="status" aria-label="Loading your account" className="flex items-center justify-center min-h-screen">
        <div aria-hidden="true" className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary"></div>
      </div>
    );
  }

  // Never mount private routes while signed out. This prevents account-only
  // effects and cached UI from flashing before the redirect completes.
  if (!user && !allowGuest) {
    return <Navigate to="/auth" replace />;
  }

  return <>{children}</>;
};
