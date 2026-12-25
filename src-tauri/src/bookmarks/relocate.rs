//! Bookmarks used to live in the connected Obsidian vault, at the same Relay/Bookmarks path they now
//! have under Documents. The first use after updating copies them over. The vault's copy is only read,
//! never changed or deleted, and an existing collection in Documents is never written over.

use std::fs;
use std::io::{ErrorKind, Read};
use std::path::Path;

use sha2::{Digest, Sha256};

use super::{checked_dir, files, folder};
use crate::error::{msg, Result};
use crate::state::AppState;

/// Everything is copied and checked here first, then put in place with one rename, so a copy that
/// stops halfway is never taken for the collection.
const ARRIVING: &str = ".Bookmarks-arriving";

/// The Documents folder that holds the collection, once any bookmarks in the vault have been brought
/// over. Everything that reads or writes bookmarks asks here first; a failed copy is tried again on
/// the next ask, and choosing another vault looks again.
pub fn home(state: &AppState) -> Result<&Path> {
    let mut settled = state.bookmarks_settled.lock().map_err(|_| msg("Bookmark folder lock poisoned"))?;
    if !*settled {
        bring_over(&state.config().tasks.vault_path, state.documents_dir())?;
        *settled = true;
    }
    Ok(state.documents_dir())
}

fn bring_over(vault: &str, home: &Path) -> Result<()> {
    match fs::symlink_metadata(folder(home)) {
        Ok(_) => return Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    if vault.is_empty() {
        return Ok(());
    }
    // Starting an empty collection while the vault is away would leave its bookmarks behind for good.
    let vault = fs::canonicalize(vault).map_err(|_| {
        msg("Relay needs your Obsidian vault once, to copy your bookmarks out of it, but couldn't open it. Reconnect it, or choose it again in Obsidian settings.")
    })?;
    if checked_dir(&vault.join("Relay"))?.is_none() {
        return Ok(());
    }
    let Some(old) = checked_dir(&folder(&vault))? else { return Ok(()) };

    let home = fs::canonicalize(home).map_err(|_| msg("Your Documents folder couldn't be opened."))?;
    let relay = home.join("Relay");
    if checked_dir(&relay)?.is_none() {
        fs::create_dir(&relay)?;
    }
    let arriving = relay.join(ARRIVING);
    clear(&arriving)?;
    let copied = copy_checked(&old, &arriving).and_then(|()| Ok(fs::rename(&arriving, folder(&home))?));
    if copied.is_err() {
        let _ = clear(&arriving);
    }
    copied.map_err(|e| msg(format!("Your bookmarks couldn't be copied to Documents. The originals are untouched. {e}")))
}

fn clear(dir: &Path) -> Result<()> {
    match fs::remove_dir_all(dir) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

fn copy_checked(from: &Path, to: &Path) -> Result<()> {
    fs::create_dir(to)?;
    for path in files(from)? {
        let (source, target) = (from.join(&path), to.join(&path));
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(&source, &target)?;
        if hash(&source)? != hash(&target)? {
            return Err(msg(format!("{} didn't copy correctly.", path.display())));
        }
    }
    Ok(())
}

fn hash(path: &Path) -> Result<[u8; 32]> {
    let mut file = fs::File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 64 * 1024];
    loop {
        match file.read(&mut buffer)? {
            0 => return Ok(hash.finalize().into()),
            read => hash.update(&buffer[..read]),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, path: &str, bytes: &str) {
        let path = root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn brings_the_vaults_bookmarks_over_once_and_leaves_the_vault_alone() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, home) = (dir.path().join("vault"), dir.path().join("Documents"));
        fs::create_dir_all(&home).unwrap();
        let note = "---\nbookmarkId: one\ntitle: One\n---\n![[Relay/Bookmarks/Attachments/one/photo.png]]\n";
        let all = [
            ("Notes/Imported/one.md", note),
            ("Attachments/one/photo.png", "picture"),
            ("Recovery/x/removed.md", "removed"),
            ("_Boards.md", "---\nversion: 1\nboards: []\n---\n"),
        ];
        for (path, text) in all {
            write(&vault, &format!("Relay/Bookmarks/{path}"), text);
        }
        write(&vault, "Relay/Tasks/other.md", "not a bookmark");
        // Left by a copy that was cut short.
        write(&home, &format!("Relay/{ARRIVING}/Notes/half.md"), "ha");

        let vault_path = vault.to_str().unwrap();
        bring_over(vault_path, &home).unwrap();
        for (path, text) in all {
            assert_eq!(fs::read_to_string(folder(&home).join(path)).unwrap(), text);
            assert_eq!(fs::read_to_string(folder(&vault).join(path)).unwrap(), text);
        }
        assert!(!folder(&home).join("Notes/half.md").exists());
        assert!(!home.join("Relay").join(ARRIVING).exists());
        assert!(!home.join("Relay/Tasks").exists());
        // The links inside the notes still lead to their media.
        let snap = super::super::snapshot(&home);
        assert!(snap.error.is_none(), "{:?}", snap.error);
        let media = serde_json::to_value(&snap.bookmarks[0]).unwrap()["media"][0].clone();
        assert!(media["mediaPath"].is_string());

        // A later start keeps what is in Documents, whatever the vault says.
        write(&home, "Relay/Bookmarks/Notes/Imported/one.md", "edited");
        write(&vault, "Relay/Bookmarks/Notes/late.md", "late");
        bring_over(vault_path, &home).unwrap();
        assert_eq!(fs::read_to_string(folder(&home).join("Notes/Imported/one.md")).unwrap(), "edited");
        assert!(!folder(&home).join("Notes/late.md").exists());
        // Nor does it need the vault any more.
        bring_over("Z:/gone", &home).unwrap();
    }

    #[test]
    fn makes_nothing_without_old_bookmarks_and_waits_for_a_vault_that_is_away() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, home) = (dir.path().join("vault"), dir.path().join("Documents"));
        fs::create_dir_all(&vault).unwrap();
        fs::create_dir_all(&home).unwrap();
        bring_over("", &home).unwrap();
        bring_over(vault.to_str().unwrap(), &home).unwrap();
        assert!(bring_over(dir.path().join("away").to_str().unwrap(), &home).is_err());
        assert!(!home.join("Relay").exists());
    }
}
