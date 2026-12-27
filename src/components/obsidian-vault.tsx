import { IconFolderOpen } from "@tabler/icons-react";
import { toastError } from "@/lib/toast-error";
import { api } from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export async function chooseVault(current?: string): Promise<boolean> {
  try {
    const path = await api.pickFolder("Choose your Obsidian vault folder", current);
    if (!path) return false;
    await api.saveObsidianVault(path);
    return true;
  } catch (e) {
    toastError(e);
    return false;
  }
}

export function VaultPathField({ vaultPath }: { vaultPath: string }) {
  return (
    <div className="flex gap-2">
      <Input aria-label="Obsidian vault path" readOnly value={vaultPath} placeholder="No vault chosen" className="flex-1 font-mono text-xs" />
      <Button variant="outline" onClick={() => void chooseVault(vaultPath)}>
        <IconFolderOpen />
        {vaultPath ? "Change…" : "Choose…"}
      </Button>
    </div>
  );
}
