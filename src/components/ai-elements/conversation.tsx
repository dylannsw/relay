"use client";

import { JumpToLatest } from "@/components/jump-to-latest";
import { cn } from "@/lib/utils";
import type { ComponentProps } from "react";
import { StickToBottom, useStickToBottomContext } from "use-stick-to-bottom";

export type ConversationProps = ComponentProps<typeof StickToBottom>;

export const Conversation = ({ className, ...props }: ConversationProps) => (
  <StickToBottom
    className={cn("relative flex-1 overflow-y-hidden", className)}
    initial="smooth"
    resize="smooth"
    role="log"
    {...props}
  />
);

export type ConversationContentProps = ComponentProps<
  typeof StickToBottom.Content
>;

export const ConversationContent = ({
  className,
  scrollClassName,
  ...props
}: ConversationContentProps) => {
  // While it follows the end, the browser mustn't also hold your place (scroll anchoring) as messages
  // coming into view are laid out: that reads as you scrolling up, and the following stops. Scrolled
  // up to read, holding your place is what you want.
  const { isAtBottom } = useStickToBottomContext();
  return (
    <StickToBottom.Content
      className={cn("flex flex-col gap-8 p-4", className)}
      scrollClassName={cn(scrollClassName, isAtBottom && "[overflow-anchor:none]")}
      {...props}
    />
  );
};

export type ConversationEmptyStateProps = ComponentProps<"div"> & {
  title?: string;
  description?: string;
  icon?: React.ReactNode;
};

export const ConversationEmptyState = ({
  className,
  title = "No messages yet",
  description = "Start a conversation to see messages here",
  icon,
  children,
  ...props
}: ConversationEmptyStateProps) => (
  <div
    className={cn(
      "flex size-full flex-col items-center justify-center gap-3 p-8 text-center",
      className
    )}
    {...props}
  >
    {children ?? (
      <>
        {icon && <div className="text-muted-foreground">{icon}</div>}
        <div className="space-y-1">
          <h3 className="font-medium text-sm">{title}</h3>
          {description && (
            <p className="text-muted-foreground text-sm">{description}</p>
          )}
        </div>
      </>
    )}
  </div>
);

/** Hooks the shared jump-to-latest button up to this conversation's scroll position. */
export const ConversationScrollButton = ({ bottom }: { bottom: number }) => {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();
  return <JumpToLatest show={!isAtBottom} bottom={bottom} onClick={() => void scrollToBottom()} />;
};
