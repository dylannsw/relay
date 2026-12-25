import { reloadBookmarks, useBookmarks } from "@/bookmarks/store";
import { closeBookmarkDialog, showBookmarks, useBookmarkUi } from "@/bookmarks/ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { AddBookmarkDialog, NewBoardDialog } from "./bookmark-editors";
import { Tip } from "@/components/tip";

/** Add bookmark and New board, opened from any page, the command bar or a Raycast link. */
export function BookmarkDialogs() {
  const { dialog } = useBookmarkUi();
  const { snapshot, error } = useBookmarks(!!dialog);
  if (!dialog) return null;
  const failure = error ?? snapshot?.error;
  const loading = !snapshot && !failure;
  const title = dialog.kind === "add" ? "Add bookmark" : "New bookmark board";

  if (snapshot && !failure) {
    return dialog.kind === "add" ? (
      <AddBookmarkDialog snapshot={snapshot} initialBoard={dialog.boardId ?? null} initialUrl={dialog.url} initialFiles={dialog.files} initialImage={dialog.image}
        onClose={closeBookmarkDialog} />
    ) : (
      <NewBoardDialog snapshot={snapshot} onClose={closeBookmarkDialog} onCreated={(board) => showBookmarks(board)} />
    );
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) closeBookmarkDialog(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{loading ? title : "Bookmarks aren’t available"}</DialogTitle>
          <DialogDescription>
            {loading ? "Loading your bookmark boards." : failure}
          </DialogDescription>
        </DialogHeader>
        {dialog.kind === "add" && dialog.url && <Tip label={dialog.url} cut align="start"><p className="truncate text-xs text-muted-foreground">{dialog.url}</p></Tip>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={closeBookmarkDialog}>Cancel</Button>
          {loading ? <Spinner /> : <Button type="button" onClick={() => void reloadBookmarks()}>Retry</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
