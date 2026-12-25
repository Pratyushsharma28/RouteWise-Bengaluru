import * as React from 'react';
import { Button } from './ui/button';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('RouteWise rendering error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#F8FAFB] p-6">
          <div className="max-w-md rounded-2xl border border-[#E2E8EE] bg-white p-6 text-center shadow-sm">
            <h1 className="font-display text-lg font-semibold text-slate-900">
              Something went wrong displaying RouteWise
            </h1>
            <p className="mt-2 text-sm text-slate-600">
              {this.state.errorMessage}
            </p>
            <div className="mt-5 flex justify-center">
              <Button
                variant="primary"
                onClick={() => window.location.reload()}
              >
                Reload application
              </Button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
