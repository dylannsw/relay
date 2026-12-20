//! Local-only site with distinctive, reproducible favicon payloads.
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

pub struct Site {
    pub url: String,
    hits: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
    worker: Option<std::thread::JoinHandle<()>>,
}

impl Site {
    pub fn start() -> Self {
        fn png(size: u32) -> Vec<u8> {
            let image = image::RgbaImage::from_fn(size, size, |x, y| {
                image::Rgba([x as u8 * 4, y as u8 * 4, 255, 255])
            });
            let mut bytes = std::io::Cursor::new(Vec::new());
            image.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
            bytes.into_inner()
        }
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let hits = Arc::new(AtomicUsize::new(0));
        let count = hits.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let quit = stop.clone();
        let worker = std::thread::spawn(move || {
            let high = png(64);
            let low = png(16);
            while !quit.load(Ordering::Relaxed) {
                let Ok((mut stream, _)) = listener.accept() else {
                    std::thread::sleep(Duration::from_millis(2));
                    continue;
                };
                let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
                let mut request = [0u8; 4096];
                let Ok(n) = stream.read(&mut request) else {
                    continue;
                };
                let text = String::from_utf8_lossy(&request[..n]);
                let path = text.split_whitespace().nth(1).unwrap_or("");
                if path == "/download" {
                    std::thread::spawn(move || {
                        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Disposition: attachment; filename=sample.txt\r\nContent-Type: text/plain\r\nContent-Length: 1048576\r\nConnection: close\r\n\r\n");
                        for _ in 0..64 {
                            if stream.write_all(&[b'x'; 16384]).is_err() { break; }
                            std::thread::sleep(Duration::from_millis(60));
                        }
                    });
                    continue;
                }
                let (mime, body): (&str, &[u8]) = match path {
                    "/icon.png" => { count.fetch_add(1, Ordering::Relaxed); ("image/png", &high) }
                    "/low.png" => ("image/png", &low),
                    "/unknown.png" => ("image/png", &high),
                    "/vector.svg" => ("image/svg+xml", b"<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16'><rect x='1' y='3' width='14' height='10' rx='2' fill='red'/><path d='M6 5L11 8L6 11Z' fill='white'/></svg>"),
                    "/vector" => ("text/html", b"<head><link rel='icon' href='/vector.svg' type='image/svg+xml'></head><body>vector icon</body>"),
                    "/low" => ("text/html", b"<head><link rel='icon' sizes='16x16' href='/low.png'></head><body>small icon</body>"),
                    "/fallback" => ("text/html", b"<head><link rel='icon' sizes='64x64' href='/unknown.png'></head><body>unbounded icon response</body>"),
                    _ => ("text/html", b"<head><link rel='icon' sizes='64x64' href='/icon.png' type='image/png'></head><body>favicon fixture</body>"),
                };
                let cache = if path == "/icon.png" {
                    "public, max-age=300"
                } else {
                    "no-store"
                };
                let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nCache-Control: {cache}\r\nConnection: close\r\n");
                if path != "/unknown.png" {
                    let _ = write!(stream, "Content-Length: {}\r\n", body.len());
                }
                let _ = write!(stream, "\r\n");
                let _ = stream.write_all(body);
            }
        });
        Self {
            url,
            hits,
            stop,
            worker: Some(worker),
        }
    }

    pub fn hits(&self) -> usize {
        self.hits.load(Ordering::Relaxed)
    }
}

impl Drop for Site {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}
