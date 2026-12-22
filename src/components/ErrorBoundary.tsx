import { Component, type ReactNode } from "react";
import { Button } from "barefoot-design";
import { logger } from "../utils/logger";

interface Props {
    children?: ReactNode;
    fallback?: ReactNode;
    onReportBug?: (error: Error) => void;
}

interface State {
    hasError: boolean;
    error: Error | null;
}

class ErrorBoundary extends Component<Props, State> {
    public state: State = {
        hasError: false,
        error: null,
    };

    public static getDerivedStateFromError(error: Error): State {
        return { hasError: true, error };
    }

    public componentDidCatch(error: Error) {
        logger.error("Uncaught error", error);
    }

    public render() {
        if (this.state.hasError) {
            if (this.props.fallback) {
                return this.props.fallback;
            }
            return (
                <div className="card error-boundary">
                    <h2>Something went wrong</h2>
                    <pre className="error-boundary-message">{this.state.error?.message}</pre>
                    <div className="error-boundary-actions">
                        <Button
                            onClick={() => this.setState({ hasError: false, error: null })}
                        >
                            Try again
                        </Button>
                        {this.state.error !== null && this.props.onReportBug !== undefined && (
                            <Button
                                onClick={() => {
                                    if (this.state.error !== null) {
                                        this.props.onReportBug?.(this.state.error);
                                    }
                                }}
                            >
                                Report this crash
                            </Button>
                        )}
                    </div>
                    <div className="table-note">
                        If this persists, please try clearing your browser data or resetting settings.
                    </div>
                </div>
            );
        }

        return this.props.children;
    }
}

export default ErrorBoundary;
