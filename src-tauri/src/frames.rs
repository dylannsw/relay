//! `relay-frame`: serves the Code page's sandboxed previews and visuals from an origin of their own.
//!
//! Relay's interface runs under a strict CSP (tauri.conf.json), and a `srcdoc`, `blob:` or `data:`
//! frame inherits its parent's policy, which would stop a visual's own scripts and CDN fonts. A
//! frame loaded from this scheme gets its own (empty) policy instead. The page travels in the URL
//! (`?h=<page>`), so nothing is stored. The frames stay sandboxed without `allow-same-origin`, so
//! they run in an opaque origin with no way into Relay or Tauri.

use std::borrow::Cow;

use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Runtime, UriSchemeContext};

pub const SCHEME: &str = "relay-frame";

pub fn respond<R: Runtime>(ctx: UriSchemeContext<'_, R>, request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    // Only Relay's own interface asks for frames; nothing else gets a page from here.
    if ctx.webview_label() != "main" {
        return status(StatusCode::FORBIDDEN);
    }
    let page = request
        .uri()
        .query()
        .and_then(|q| url::form_urlencoded::parse(q.as_bytes()).find(|(k, _)| k == "h").map(|(_, v)| v.into_owned()));
    let Some(page) = page else { return status(StatusCode::NOT_FOUND) };
    Response::builder()
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(Cow::Owned(page.into_bytes()))
        .unwrap_or_else(|_| status(StatusCode::INTERNAL_SERVER_ERROR))
}

fn status(code: StatusCode) -> Response<Cow<'static, [u8]>> {
    let mut response = Response::new(Cow::Borrowed(&[][..]));
    *response.status_mut() = code;
    response
}
