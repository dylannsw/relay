//! Small, profile-local favicon pipeline. Only bytes already seen by the tab's
//! WebView2 session enter this module; the UI never gets a remote image URL.
use std::collections::VecDeque;
use std::io::Cursor;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageFormat, ImageReader, Limits};
use sha2::{Digest, Sha256};

pub const MAX_SOURCE: usize = 256 * 1024;
const MAX_DIMENSION: u32 = 1024;
// 16 logical pixels, with enough detail for up to 4x display scaling.
const MAX_OUTPUT: u32 = 64;
const CACHE_ENTRIES: usize = 128;

#[derive(Debug)]
pub struct Icon {
    pub data: String,
    pub size: u32,
}

/// WebView2 already decoded and encoded this PNG in its own process. Keep its
/// immediate fallback cheap; original, untrusted website bytes use `decode`.
pub fn native_png(bytes: &[u8]) -> Option<Arc<Icon>> {
    if bytes.len() > 65536 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return None;
    }
    let (w, h) = ImageReader::with_format(Cursor::new(bytes), ImageFormat::Png)
        .into_dimensions()
        .ok()?;
    let size = w.max(h);
    if w == 0 || h == 0 || size > 256 {
        return None;
    }
    Some(Arc::new(Icon {
        data: format!("data:image/png;base64,{}", STANDARD.encode(bytes)),
        size,
    }))
}

type Key = [u8; 32];
type Cache = VecDeque<(Key, Arc<Icon>)>;
static CACHE: Mutex<Cache> = Mutex::new(VecDeque::new());
static CACHE_EPOCH: AtomicU64 = AtomicU64::new(0);

pub fn cache_epoch() -> u64 {
    CACHE_EPOCH.load(Ordering::Acquire)
}

struct Remembered {
    site: String,
    uri: String,
    native: Key,
    expires: Instant,
    original: Arc<Icon>,
}
static REMEMBERED: Mutex<VecDeque<Remembered>> = Mutex::new(VecDeque::new());

/// Reuse a larger frame when WebView2 serves its native cached favicon without
/// exposing the body again. Require a fresh, explicitly cacheable original,
/// the same page origin, exact icon URI and identical native PNG fingerprint.
pub fn cached_original(site: &str, uri: &str, native: &Icon) -> Option<Arc<Icon>> {
    let key: Key = Sha256::digest(native.data.as_bytes()).into();
    let mut cache = REMEMBERED.lock().ok()?;
    cache.retain(|e| e.expires > Instant::now());
    let i = cache
        .iter()
        .position(|e| e.site == site && e.uri == uri && e.native == key)?;
    let entry = cache.remove(i)?;
    let original = entry.original.clone();
    cache.push_back(entry);
    Some(original)
}

pub fn remember_original(
    site: &str,
    uri: &str,
    native: &Icon,
    original: &Arc<Icon>,
    expires: Instant,
) {
    if site.is_empty()
        || uri.is_empty()
        || original.size <= native.size
        || expires <= Instant::now()
    {
        return;
    }
    let native = Sha256::digest(native.data.as_bytes()).into();
    if let Ok(mut cache) = REMEMBERED.lock() {
        cache.retain(|e| e.expires > Instant::now() && !(e.site == site && e.uri == uri));
        if cache.len() >= CACHE_ENTRIES {
            cache.pop_front();
        }
        cache.push_back(Remembered {
            site: site.into(),
            uri: uri.into(),
            native,
            expires,
            original: original.clone(),
        });
    }
}

pub fn forget_original(site: &str, uri: &str) {
    if let Ok(mut cache) = REMEMBERED.lock() {
        cache.retain(|e| e.site != site || e.uri != uri);
    }
}

pub fn cache_expiry(control: &str, age: &str, vary: &str) -> Option<Instant> {
    if !vary.trim().is_empty() && !vary.trim().eq_ignore_ascii_case("accept-encoding") {
        return None;
    }
    let mut seconds = None;
    for part in control.split(',').map(str::trim) {
        let (name, value) = part.split_once('=').unwrap_or((part, ""));
        match name.trim().to_ascii_lowercase().as_str() {
            "private" | "no-store" | "no-cache" => return None,
            "max-age" => seconds = value.trim_matches('"').trim().parse::<u64>().ok(),
            _ => {}
        }
    }
    let age = if age.trim().is_empty() {
        0
    } else {
        age.trim().parse::<u64>().ok()?
    };
    let remaining = seconds?.saturating_sub(age).min(3600);
    (remaining > 0).then(|| Instant::now() + Duration::from_secs(remaining))
}

/// Cache by content, not URL: a login, dynamic badge or updated icon with the
/// same URL never inherits another tab's old image. No URLs or images on disk.
#[cfg(test)]
fn decode(bytes: &[u8]) -> Option<Arc<Icon>> {
    decode_for_epoch(bytes, cache_epoch())
}

pub fn decode_for_epoch(bytes: &[u8], epoch: u64) -> Option<Arc<Icon>> {
    if bytes.is_empty() || bytes.len() > MAX_SOURCE {
        return None;
    }
    let key: Key = Sha256::digest(bytes).into();
    if let Ok(mut cache) = CACHE.lock() {
        if epoch != cache_epoch() {
            return None;
        }
        if let Some(index) = cache.iter().position(|(k, _)| *k == key) {
            let hit = cache.remove(index)?;
            let icon = hit.1.clone();
            cache.push_back(hit);
            return Some(icon);
        }
    }
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    if !matches!(
        reader.format()?,
        ImageFormat::Png
            | ImageFormat::Ico
            | ImageFormat::Jpeg
            | ImageFormat::WebP
            | ImageFormat::Gif
            | ImageFormat::Bmp
    ) {
        return None;
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DIMENSION);
    limits.max_image_height = Some(MAX_DIMENSION);
    limits.max_alloc = Some(16 * 1024 * 1024);
    reader.limits(limits);
    let mut image = reader.decode().ok()?;
    let size = image.width().max(image.height());
    if size == 0 || size > MAX_DIMENSION {
        return None;
    }
    // Never upscale; preserve natural pixels and aspect ratio. Downsample only
    // when there is more detail than even a high-DPI 16px tab can display.
    if size > MAX_OUTPUT {
        image = image.resize(
            MAX_OUTPUT,
            MAX_OUTPUT,
            image::imageops::FilterType::Lanczos3,
        );
    }
    let mut png = Cursor::new(Vec::new());
    image.to_rgba8().write_to(&mut png, ImageFormat::Png).ok()?;
    let icon = Arc::new(Icon {
        data: format!(
            "data:image/png;base64,{}",
            STANDARD.encode(png.into_inner())
        ),
        size: size.min(MAX_OUTPUT),
    });
    if let Ok(mut cache) = CACHE.lock() {
        if epoch != cache_epoch() {
            return None;
        }
        // Another worker may have decoded identical bytes while we worked.
        if let Some((_, hit)) = cache.iter().find(|(k, _)| *k == key) {
            return Some(hit.clone());
        }
        if cache.len() >= CACHE_ENTRIES {
            cache.pop_front();
        }
        cache.push_back((key, icon.clone()));
    }
    Some(icon)
}

pub fn clear_cache() {
    if let Ok(mut cache) = CACHE.lock() {
        CACHE_EPOCH.fetch_add(1, Ordering::AcqRel);
        cache.clear();
    }
    if let Ok(mut cache) = REMEMBERED.lock() {
        cache.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(width: u32, height: u32, format: ImageFormat) -> Vec<u8> {
        let img = image::RgbaImage::from_pixel(width, height, image::Rgba([20, 80, 190, 255]));
        let mut bytes = Cursor::new(Vec::new());
        img.write_to(&mut bytes, format).unwrap();
        bytes.into_inner()
    }

    #[test]
    fn retains_high_dpi_detail_without_upscaling_or_distorting() {
        for (width, height, expected) in [
            (16, 16, (16, 16)),
            (32, 32, (32, 32)),
            (64, 64, (64, 64)),
            (128, 64, (64, 32)),
        ] {
            let icon = decode(&fixture(width, height, ImageFormat::Png)).unwrap();
            let bytes = STANDARD
                .decode(icon.data.strip_prefix("data:image/png;base64,").unwrap())
                .unwrap();
            let png = image::load_from_memory(&bytes).unwrap();
            assert_eq!((png.width(), png.height()), expected);
        }
    }

    #[test]
    fn accepts_ico_and_reuses_only_identical_content() {
        let bytes = fixture(48, 48, ImageFormat::Ico);
        let a = decode(&bytes).unwrap();
        assert_eq!(a.size, 48);
        assert!(Arc::ptr_eq(&a, &decode(&bytes).unwrap()));
        assert!(!Arc::ptr_eq(
            &a,
            &decode(&fixture(32, 32, ImageFormat::Ico)).unwrap()
        ));
    }

    #[test]
    fn rejects_unbounded_and_non_raster_content() {
        assert!(decode(b"<svg xmlns='http://www.w3.org/2000/svg' />").is_none());
        assert!(decode(&vec![0; MAX_SOURCE + 1]).is_none());
        assert!(decode(&fixture(MAX_DIMENSION + 1, 1, ImageFormat::Png)).is_none());
        assert!(decode(b"\x89PNG\r\n\x1a\n").is_none());
    }

    #[test]
    fn remembered_original_requires_exact_native_identity_and_cache_permission() {
        let lo = decode(&fixture(16, 16, ImageFormat::Png)).unwrap();
        let hi = decode(&fixture(64, 64, ImageFormat::Png)).unwrap();
        let expiry = cache_expiry("public, max-age=300", "5", "Accept-Encoding").unwrap();
        remember_original(
            "https://fixture.test",
            "https://fixture.test/icon",
            &lo,
            &hi,
            expiry,
        );
        assert!(Arc::ptr_eq(
            &hi,
            &cached_original("https://fixture.test", "https://fixture.test/icon", &lo).unwrap()
        ));
        assert!(
            cached_original("https://elsewhere.test", "https://fixture.test/icon", &lo).is_none()
        );
        assert!(
            cached_original("https://fixture.test", "https://fixture.test/icon", &hi).is_none()
        );
        assert!(cache_expiry("private, max-age=300", "", "").is_none());
        assert!(cache_expiry("no-store, max-age=300", "", "").is_none());
        assert!(cache_expiry("max-age=300", "300", "").is_none());
        assert!(cache_expiry("max-age=300", "", "Cookie").is_none());
        forget_original("https://fixture.test", "https://fixture.test/icon");
        assert!(
            cached_original("https://fixture.test", "https://fixture.test/icon", &lo).is_none()
        );
    }
}
