import { Component, type ReactNode } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Button } from "@/components/ui/button";

/**
 * Keeps a page's crash to that page: shows what went wrong, with a way to try again, instead of
 * React unmounting the whole app to a blank window.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; label: string }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error(`${this.props.label} crashed`, error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <ScrollArea className="h-full" viewportClassName="flex flex-col gap-3 p-6">
        <p className="text-sm font-medium">{this.props.label} hit an error</p>
        <pre className="rounded-lg bg-muted p-3 text-xs whitespace-pre-wrap select-text">
          {error.message}
          {"\n\n"}
          {error.stack}
        </pre>
        <div>
          <Button variant="outline" size="sm" onClick={() => this.setState({ error: null })}>
            Try Again
          </Button>
        </div>
      </ScrollArea>
    );
  }
}
