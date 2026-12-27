//! A project's git changes for the Code page's diff panel: what the working tree changes against
//! the last commit (`git diff HEAD`), new files included, as the Claude app's "main → working tree".

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;

use crate::error::{msg, Result};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// New files past this size, or that aren't text, are listed without their lines.
const MAX_FILE: u64 = 1024 * 1024;

/// A new folder holding more files than this comes as one entry with its count, its files unread:
/// build output that isn't ignored can be thousands, which took seconds to open in the panel.
const MAX_FOLDER_FILES: usize = 200;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiff {
    /// The branch checked out, or None when detached.
    pub branch: Option<String>,
    /// Unified diff text, new (untracked) files written into it as added files.
    pub diff: String,
    /// New folders with too many files to list; none of theirs are in `diff`.
    pub folders: Vec<NewFolder>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewFolder {
    /// Relative to the repository's top, as git names it, without the last slash.
    pub path: String,
    pub files: usize,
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

/// The new files to list, and the new folders too big for that. Both arguments are `git ls-files -z`
/// output: every new file, and the same with each wholly new folder as one `folder/`.
fn fold_new_folders<'a>(files: &'a str, collapsed: &'a str) -> (Vec<&'a str>, Vec<NewFolder>) {
    let folders: HashSet<&str> = collapsed.split('\0').filter(|p| p.ends_with('/')).collect();
    let folder_of = |f: &'a str| f.match_indices('/').map(|(i, _)| &f[..=i]).find(|d| folders.contains(d));
    let files: Vec<&str> = files.split('\0').filter(|p| !p.is_empty()).collect();
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for d in files.iter().filter_map(|f| folder_of(f)) {
        *counts.entry(d).or_default() += 1;
    }
    counts.retain(|_, n| *n > MAX_FOLDER_FILES);
    let listed = files.into_iter().filter(|f| !folder_of(f).is_some_and(|d| counts.contains_key(d))).collect();
    let folded = counts.into_iter().map(|(d, files)| NewFolder { path: d.trim_end_matches('/').to_string(), files }).collect();
    (listed, folded)
}

/// The project before and after a turn: two trees taken by `snapshot`. Git drops them with its other
/// loose objects, two weeks or more after they were taken.
#[derive(Debug, Clone, PartialEq, Serialize, serde::Deserialize)]
pub struct Snapshots {
    pub from: String,
    pub to: String,
}

/// A tree's id, and nothing git could read as an option or another revision.
fn tree_id(id: &str) -> Result<&str> {
    let ok = matches!(id.len(), 40 | 64) && id.bytes().all(|b| b.is_ascii_hexdigit());
    ok.then_some(id).ok_or_else(|| msg("That isn't a saved turn."))
}

/// What one turn changed, laid out as the uncommitted changes are: changed files, then new ones, with
/// large new files left without their lines and big new folders as one entry.
async fn turn_diff(cwd: &Path, turn: &Snapshots) -> Result<GitDiff> {
    let (from, to) = (tree_id(&turn.from)?, tree_id(&turn.to)?);
    let gone = |_| msg("This turn's changes are no longer saved.");
    let raw = git(cwd, &["diff-tree", "-r", "-t", "--raw", "--no-renames", "-z", from, to]).await.map_err(gone)?;
    let (files, collapsed) = new_paths(&raw);
    let (_, folders) = fold_new_folders(&files, &collapsed);
    let left_out: Vec<String> = folders.iter().map(|f| format!(":(top,exclude,literal){}", f.path)).collect();
    let limit = format!("core.bigFileThreshold={MAX_FILE}");
    let shape = ["--no-color", "--no-ext-diff", "--no-renames", "-U3"];
    let mut changed = vec!["diff", "--diff-filter=a"];
    let mut added = vec!["-c", &limit, "diff", "--diff-filter=A"];
    for args in [&mut changed, &mut added] {
        args.extend(shape);
        args.extend([from, to, "--", ":/"]);
        args.extend(left_out.iter().map(String::as_str));
    }
    let (changed, added) = tokio::join!(git(cwd, &changed), git(cwd, &added));
    Ok(GitDiff { branch: None, diff: changed.map_err(gone)? + &added.map_err(gone)?, folders })
}

/// The new files in `git diff-tree -r -t --raw -z` output, and its new folders as `folder/`: the two
/// lists `fold_new_folders` takes.
fn new_paths(raw: &str) -> (String, String) {
    let (mut files, mut folders) = (String::new(), String::new());
    let mut parts = raw.split('\0');
    while let (Some(info), Some(path)) = (parts.next(), parts.next()) {
        let mut info = info.split(' ');
        let (mode, status) = (info.nth(1), info.nth(2));
        if status != Some("A") {
            continue;
        }
        let (list, end) = if mode == Some("040000") { (&mut folders, "/\0") } else { (&mut files, "\0") };
        list.push_str(path);
        list.push_str(end);
    }
    (files, folders)
}

/// The project's changes against its last commit or, given a `turn`, what that turn changed.
#[tauri::command]
pub async fn agent_git_diff(cwd: String, turn: Option<Snapshots>) -> Result<GitDiff> {
    let root = PathBuf::from(&cwd);
    if let Some(turn) = turn {
        return turn_diff(&root, &turn).await;
    }
    // None of these needs another's answer, so they're all asked at once: starting git is most of the wait.
    let (inside, branch, head, diff, top, untracked) = tokio::join!(
        git(&root, &["rev-parse", "--is-inside-work-tree"]),
        git(&root, &["branch", "--show-current"]),
        git(&root, &["rev-parse", "--verify", "-q", "HEAD"]),
        git(&root, &["diff", "HEAD", "--no-color", "--no-ext-diff", "--no-renames", "-U3"]),
        git(&root, &["rev-parse", "--show-toplevel"]),
        git(&root, &["ls-files", "--others", "--exclude-standard", "--full-name", "-z", ":/"]),
    );
    inside.map_err(|_| msg("This folder isn't a git repository."))?;
    let branch = branch.ok().map(|b| b.trim().to_string()).filter(|b| !b.is_empty());
    // A repository with no commit yet has nothing to compare against: everything is new.
    let mut diff = if head.is_ok() { diff? } else { String::new() };
    // Paths from git are relative to the repository's top, which may sit above the project folder.
    let top = top.map(|t| PathBuf::from(t.trim())).unwrap_or(root.clone());
    let untracked = untracked.unwrap_or_default();
    // Asked for only when there are enough new files for a folder to be too big.
    let collapsed = if untracked.matches('\0').count() > MAX_FOLDER_FILES {
        git(&root, &["ls-files", "--others", "--exclude-standard", "--directory", "--full-name", "-z", ":/"]).await.unwrap_or_default()
    } else {
        String::new()
    };
    let (files, folders) = fold_new_folders(&untracked, &collapsed);
    for rel in files {
        diff.push_str(&added_file(&top, rel));
    }
    Ok(GitDiff { branch, diff, folders })
}

/// A file of the repository as it is on disk, for the lines a diff leaves out. `path` is relative to
/// the repository's top, as git names it; nothing outside the repository is read. Given a `tree`, the
/// file as that snapshot has it.
#[tauri::command]
pub async fn agent_read_file(cwd: String, path: String, tree: Option<String>) -> Result<String> {
    let root = PathBuf::from(&cwd);
    if let Some(tree) = tree {
        let blob = format!("{}:{path}", tree_id(&tree)?);
        let size = git(&root, &["cat-file", "-s", &blob]).await.map_err(|_| msg("That file is no longer saved."))?;
        if size.trim().parse::<u64>().map_or(true, |n| n > 8 * MAX_FILE) {
            return Err(msg("That file is too large to show."));
        }
        return git(&root, &["cat-file", "blob", &blob]).await;
    }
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

/// A reply's link to a folder opens it in File Explorer (the changes panel shows files only).
/// Returns whether `path` (absolute, or relative to `cwd`) was a folder; a file is left to the panel.
#[tauri::command]
pub async fn agent_open_folder(app: tauri::AppHandle, cwd: String, path: String) -> Result<bool> {
    use tauri_plugin_opener::OpenerExt;
    let target = Path::new(&cwd).join(&path); // an absolute `path` replaces `cwd`
    if !target.is_dir() {
        return Ok(false);
    }
    app.opener().open_path(target.to_string_lossy(), None::<&str>).map_err(|e| msg(e.to_string()))?;
    Ok(true)
}

/// A file a turn changed, with the lines it added and removed (None for a binary file).
#[derive(Debug, Clone, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub added: Option<u64>,
    pub removed: Option<u64>,
    /// The turn created this file (absent in turns saved before this was recorded).
    #[serde(default)]
    pub created: bool,
}

/// The working tree as it is now, new files included and ignored ones left out, saved as a git
/// tree without touching your index, branch or stash: a copy of the index takes the changes and
/// `write-tree` names the result. Line endings are stored as git stores them, so a file that only
/// changed from LF to CRLF is the same tree. None outside a git repository.
pub async fn snapshot(cwd: &Path) -> Option<(PathBuf, String)> {
    let root = PathBuf::from(git(cwd, &["rev-parse", "--show-toplevel"]).await.ok()?.trim());
    let index = git(&root, &["rev-parse", "--git-path", "index"]).await.ok()?;
    let index = root.join(index.trim());
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let tmp = std::env::temp_dir().join(format!("relay-index-{}-{nanos}", std::process::id()));
    // The real index carries each file's last known state, so only changed files get read again.
    if std::fs::copy(&index, &tmp).is_err() {
        let _ = std::fs::write(&tmp, b"");
    }
    let tree = async {
        git_index(&root, &tmp, &["add", "-A"]).await?;
        git_index(&root, &tmp, &["write-tree"]).await
    }
    .await;
    let _ = std::fs::remove_file(&tmp);
    Some((root, tree.ok()?.trim().to_string()))
}

/// The files that differ between two snapshots of `root`, with full paths.
pub async fn changes(root: &Path, from: &str, to: &str) -> Result<Vec<FileChange>> {
    let out = git(root, &["diff", "--numstat", "--no-renames", "-z", from, to]).await?;
    // `A` records of the name-status listing are the files that weren't in the first snapshot.
    let status = git(root, &["diff", "--name-status", "--no-renames", "-z", from, to]).await.unwrap_or_default();
    let mut parts = status.split('\0');
    let mut created = std::collections::HashSet::new();
    while let (Some(code), Some(rel)) = (parts.next(), parts.next()) {
        if code == "A" {
            created.insert(rel.to_string());
        }
    }
    let mut files = parse_numstat(root, &out);
    for f in &mut files {
        let rel = Path::new(&f.path).strip_prefix(root).map(|p| p.to_string_lossy().replace('\\', "/")).unwrap_or_default();
        f.created = created.contains(&rel);
    }
    Ok(files)
}

fn parse_numstat(root: &Path, out: &str) -> Vec<FileChange> {
    out.split('\0')
        .filter_map(|rec| {
            let mut f = rec.splitn(3, '\t');
            let (added, removed, rel) = (f.next()?, f.next()?, f.next()?.trim_start_matches('\n'));
            if rel.is_empty() {
                return None;
            }
            let path = root.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR));
            Some(FileChange { path: path.to_string_lossy().into_owned(), added: added.parse().ok(), removed: removed.parse().ok(), created: false })
        })
        .collect()
}

/// `git` against another index file.
async fn git_index(cwd: &Path, index: &Path, args: &[&str]) -> Result<String> {
    let mut cmd = tokio::process::Command::new("git");
    cmd.arg("-C").arg(cwd).args(["-c", "core.quotepath=off"]).args(args).env("GIT_INDEX_FILE", index);
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = tokio::time::timeout(Duration::from_secs(60), cmd.output())
        .await
        .map_err(|_| msg("git took too long to answer."))?
        .map_err(|e| msg(format!("Couldn't run git: {e}")))?;
    if !out.status.success() {
        return Err(msg(String::from_utf8_lossy(&out.stderr).trim().to_string()));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap().status.success();
        assert!(ok, "git {args:?}");
    }

    /// A new folder too big to list is one entry with its count and none of its files in the diff;
    /// small new folders and loose new files still come file by file, and ignored files not at all.
    #[test]
    fn big_new_folders_come_as_one_entry() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        run(dir, &["init", "-q"]);
        std::fs::write(dir.join(".gitignore"), "target/\n").unwrap();
        std::fs::create_dir_all(dir.join("app/src")).unwrap();
        std::fs::write(dir.join("app/src/main.rs"), "fn main() {}\n").unwrap();
        run(dir, &["add", "-A"]);
        run(dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);
        for (folder, n) in [("app/debug/deps", MAX_FOLDER_FILES), ("app/debug/build", 1), ("app/target", 300), ("app/small", 3), ("exact", MAX_FOLDER_FILES)] {
            std::fs::create_dir_all(dir.join(folder)).unwrap();
            for i in 0..n {
                std::fs::write(dir.join(folder).join(format!("f{i}.txt")), "x\n").unwrap();
            }
        }
        std::fs::write(dir.join("app/src/new.rs"), "// new\n").unwrap();

        // From a folder inside the repository too: paths stay relative to its top.
        for cwd in [dir.to_path_buf(), dir.join("app")] {
            let d = tauri::async_runtime::block_on(agent_git_diff(cwd.to_string_lossy().into_owned(), None)).unwrap();
            assert_eq!(d.folders, [NewFolder { path: "app/debug".into(), files: MAX_FOLDER_FILES + 1 }]);
            let listed: Vec<&str> = d.diff.lines().filter(|l| l.starts_with("diff --git")).collect();
            assert_eq!(listed.len(), 3 + MAX_FOLDER_FILES + 1);
            assert!(!d.diff.contains("app/debug/") && !d.diff.contains("app/target/"));
            assert!(d.diff.contains("b/app/small/f2.txt") && d.diff.contains("b/app/src/new.rs"));
        }
    }

    /// A turn's diff is only what that turn changed: not what was uncommitted before it, nor what
    /// changed after. Files read from it are as the turn left them, and it's laid out as the
    /// uncommitted changes are.
    #[test]
    fn a_turn_shows_only_its_own_changes() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let wait = |f| tauri::async_runtime::block_on(f);
        run(dir, &["init", "-q"]);
        std::fs::create_dir_all(dir.join("app")).unwrap();
        for f in ["a.txt", "b.txt", "app/gone.txt"] {
            std::fs::write(dir.join(f), "one\ntwo\n").unwrap();
        }
        run(dir, &["add", "-A"]);
        run(dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);

        std::fs::write(dir.join("b.txt"), "one\nbefore the turn\n").unwrap();
        let (_, from) = wait(snapshot(dir)).unwrap();
        std::fs::write(dir.join("a.txt"), "one\nin the turn\n").unwrap();
        std::fs::write(dir.join("app/new [1].txt"), "new\n").unwrap();
        std::fs::write(dir.join("app/big.txt"), "x\n".repeat(MAX_FILE as usize)).unwrap();
        std::fs::remove_file(dir.join("app/gone.txt")).unwrap();
        std::fs::create_dir_all(dir.join("app/out [2]/deps")).unwrap();
        for i in 0..=MAX_FOLDER_FILES {
            std::fs::write(dir.join(format!("app/out [2]/deps/f{i}.txt")), "x\n").unwrap();
        }
        let (_, to) = wait(snapshot(dir)).unwrap();
        std::fs::write(dir.join("a.txt"), "one\nafter the turn\n").unwrap();

        let turn = Snapshots { from, to: to.clone() };
        // From a folder inside the repository too: paths stay relative to its top.
        for cwd in [dir.to_path_buf(), dir.join("app")] {
            let cwd = cwd.to_string_lossy().into_owned();
            let d = tauri::async_runtime::block_on(agent_git_diff(cwd.clone(), Some(turn.clone()))).unwrap();
            let listed: Vec<&str> = d.diff.lines().filter(|l| l.starts_with("diff --git")).collect();
            assert_eq!(listed, [
                "diff --git a/a.txt b/a.txt",
                "diff --git a/app/gone.txt b/app/gone.txt",
                "diff --git a/app/big.txt b/app/big.txt",
                "diff --git a/app/new [1].txt b/app/new [1].txt",
            ]);
            assert!(d.diff.contains("+in the turn") && !d.diff.contains("before the turn") && !d.diff.contains("after the turn"));
            assert!(d.diff.contains("Binary files /dev/null and b/app/big.txt differ"));
            assert_eq!(d.folders, [NewFolder { path: "app/out [2]".into(), files: MAX_FOLDER_FILES + 1 }]);
            let read = tauri::async_runtime::block_on(agent_read_file(cwd.clone(), "a.txt".into(), Some(to.clone()))).unwrap();
            assert_eq!(read, "one\nin the turn\n");

            // Snapshots git has dropped, and anything that isn't one.
            let old = Snapshots { from: "0".repeat(39) + "1", to: to.clone() };
            assert!(tauri::async_runtime::block_on(agent_git_diff(cwd.clone(), Some(old))).is_err());
            let option = Snapshots { from: "--output=x".into(), to: to.clone() };
            assert!(tauri::async_runtime::block_on(agent_git_diff(cwd.clone(), Some(option))).is_err());
            assert!(tauri::async_runtime::block_on(agent_read_file(cwd, "a.txt".into(), Some("HEAD".into()))).is_err());
        }
    }

    /// A turn's changes come from the files: edits made any way count, new files count, ignored
    /// files and line-ending flips don't, and your index is left alone.
    #[test]
    fn turn_changes_come_from_the_files() {
        let dir = std::env::temp_dir().join(format!("relay-git-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        run(&dir, &["init", "-q"]);
        run(&dir, &["config", "core.autocrlf", "true"]);
        std::fs::write(dir.join(".gitignore"), "out/\n").unwrap();
        std::fs::write(dir.join("a.txt"), "one\ntwo\n").unwrap();
        std::fs::write(dir.join("b.txt"), "x\ny\n").unwrap();
        run(&dir, &["add", "-A"]);
        run(&dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);

        let (root, before) = tauri::async_runtime::block_on(snapshot(&dir)).unwrap();
        std::fs::write(dir.join("a.txt"), "one\r\ntwo\r\nthree\r\n").unwrap(); // CRLF + one line
        std::fs::write(dir.join("b.txt"), "x\r\ny\r\n").unwrap(); // line endings only
        std::fs::write(dir.join("new.txt"), "n\n").unwrap();
        std::fs::create_dir_all(dir.join("out")).unwrap();
        std::fs::write(dir.join("out/skip.txt"), "z\n").unwrap();
        let (_, after) = tauri::async_runtime::block_on(snapshot(&dir)).unwrap();
        let files = tauri::async_runtime::block_on(changes(&root, &before, &after)).unwrap();

        let name = |f: &FileChange| Path::new(&f.path).file_name().unwrap().to_string_lossy().into_owned();
        let got: Vec<(String, Option<u64>, Option<u64>)> = files.iter().map(|f| (name(f), f.added, f.removed)).collect();
        assert_eq!(got, [("a.txt".into(), Some(1), Some(0)), ("new.txt".into(), Some(1), Some(0))]);
        assert!(Path::new(&files[0].path).is_absolute());
        assert_eq!(files.iter().map(|f| f.created).collect::<Vec<_>>(), [false, true]);
        // Nothing was staged in the real index.
        let staged = std::process::Command::new("git").arg("-C").arg(&dir).args(["diff", "--cached", "--name-only"]).output().unwrap();
        assert!(staged.stdout.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
