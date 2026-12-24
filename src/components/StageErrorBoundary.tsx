import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface StageErrorBoundaryProps {
  label?: string;
  children: ReactNode;
  onReset?: () => void;
}

interface StageErrorBoundaryState {
  hasError: boolean;
  message: string;
}

/**
 * Crisp error boundary around the 3D Game Dev Stage, Compare View, Shader Lab,
 * and asset tabs so a WebGL/decoder/runtime fault never crashes the chat shell.
 */
export class StageErrorBoundary extends Component<
  StageErrorBoundaryProps,
  StageErrorBoundaryState
> {
  state: StageErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: unknown): StageErrorBoundaryState {
    const message =
      error instanceof Error && error.message
        ? error.message
        : 'Unexpected rendering error in stage panel.';
    return { hasError: true, message };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error state is surfaced directly in the fallback UI with a one-click retry.
  }

  private handleRetry = () => {
    this.setState({ hasError: false, message: '' });
    this.props.onReset?.();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const label = this.props.label || 'Game Dev Stage';

    return (
      <div
        role="alert"
        data-testid="stage-error-boundary"
        className="flex flex-col items-center justify-center gap-2.5 p-6 text-center bg-[#07090E] border border-rose-500/25 rounded-xl min-h-[220px]"
      >
        <div className="w-9 h-9 rounded-lg border border-rose-400/35 bg-rose-500/12 text-rose-300 flex items-center justify-center">
          <AlertTriangle className="w-4 h-4" />
        </div>
        <div className="space-y-1 max-w-[300px]">
          <div className="font-mono text-xs font-medium text-zinc-100">
            {label} hit an error
          </div>
          <div className="font-mono text-[10.5px] text-rose-200/85 break-words">
            {this.state.message}
          </div>
        </div>
        <button
          type="button"
          onClick={this.handleRetry}
          className="h-7 px-3 rounded-lg border border-white/15 bg-white/[0.06] hover:bg-white/[0.12] font-mono text-[10.5px] text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
        >
          <RefreshCw className="w-3 h-3" />
          <span>Reload {label}</span>
        </button>
      </div>
    );
  }
}
