//! A project's git changes for the Code page's diff panel: what the working tree changes against
//! the last commit (`git diff HEAD`), new files included, as the Claude app's "main → working tree".

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;

use crate::error::{msg, Result};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// New files past this size, or that aren't text, are listed without their lines.
const MAX_FILE: u64 = 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiff {
    /// The branch checked out, or None when detached.
    pub branch: Option<String>,
    /// Unified diff text, new (untracked) files written into it as added files.
    pub diff: String,
}

async fn git(cwd: &Path, args: &[&str]) -> Result<String> {
    let mut cmd = tokio::process::Command::new("git");
    cmd.arg("-C").arg(cwd).args(["-c", "core.quotepath=off"]).args(args);
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = tokio::time::timeout(Duration::from_secs(30), cmd.output())
        .await
        .map_err(|_| msg("git took too long to answer."))?
        .map_err(|e| msg(format!("Couldn't run git: {e}")))?;
    if !out.status.success() {
        return Err(msg(String::from_utf8_lossy(&out.stderr).trim().to_string()));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// A new file as a unified diff of its own: every line added. Binary or very large files get the
/// header alone, which git's own diff also gives a binary file.
fn added_file(root: &Path, rel: &str) -> String {
    let mut out = format!("diff --git a/{rel} b/{rel}\nnew file mode 100644\n");
    let path = root.join(rel);
    let text = std::fs::metadata(&path)
        .ok()
        .filter(|m| m.is_file() && m.len() <= MAX_FILE)
        .and_then(|_| std::fs::read(&path).ok())
        .filter(|b| !b.contains(&0))
        .and_then(|b| String::from_utf8(b).ok());
    let Some(text) = text else {
        out.push_str(&format!("Binary files /dev/null and b/{rel} differ\n"));
        return out;
    };
    let lines: Vec<&str> = text.lines().collect();
    out.push_str(&format!("--- /dev/null\n+++ b/{rel}\n"));
    if !lines.is_empty() {
        out.push_str(&format!("@@ -0,0 +1,{} @@\n", lines.len()));
        for l in lines {
            out.push('+');
            out.push_str(l);
            out.push('\n');
        }
    }
    out
}

#[tauri::command]
pub async fn agent_git_diff(cwd: String) -> Result<GitDiff> {
    let root = PathBuf::from(&cwd);
    git(&root, &["rev-parse", "--is-inside-work-tree"]).await.map_err(|_| msg("This folder isn't a git repository."))?;
    let branch = git(&root, &["branch", "--show-current"]).await.ok().map(|b| b.trim().to_string()).filter(|b| !b.is_empty());
    // A repository with no commit yet has nothing to compare against: everything is new.
    let has_head = git(&root, &["rev-parse", "--verify", "-q", "HEAD"]).await.is_ok();
    let mut diff = if has_head {
        git(&root, &["diff", "HEAD", "--no-color", "--no-ext-diff", "--no-renames", "-U3"]).await?
    } else {
        String::new()
    };
    // Paths from git are relative to the repository's top, which may sit above the project folder.
    let top = git(&root, &["rev-parse", "--show-toplevel"]).await.map(|t| PathBuf::from(t.trim())).unwrap_or(root.clone());
    let untracked = git(&root, &["ls-files", "--others", "--exclude-standard", "--full-name", "-z", ":/"]).await.unwrap_or_default();
    for rel in untracked.split('\0').filter(|p| !p.is_empty()) {
        diff.push_str(&added_file(&top, rel));
    }
    Ok(GitDiff { branch, diff })
}

/// A file of the repository as it is on disk, for the lines a diff leaves out. `path` is relative to
/// the repository's top, as git names it; nothing outside the repository is read.
#[tauri::command]
pub async fn agent_read_file(cwd: String, path: String) -> Result<String> {
    let root = PathBuf::from(&cwd);
    let top = git(&root, &["rev-parse", "--show-toplevel"]).await.map(|t| PathBuf::from(t.trim())).unwrap_or(root);
    let top = top.canonicalize().map_err(|e| msg(e.to_string()))?;
    let file = top.join(&path).canonicalize().map_err(|e| msg(e.to_string()))?;
    if !file.starts_with(&top) {
        return Err(msg("That file is outside the project."));
    }
    if std::fs::metadata(&file).map(|m| m.len() > 8 * MAX_FILE).unwrap_or(true) {
        return Err(msg("That file is too large to show."));
    }
    let bytes = std::fs::read(&file).map_err(|e| msg(e.to_string()))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}
