//! Local-only site with distinctive, reproducible favicon payloads.
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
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
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let hits = Arc::new(AtomicUsize::new(0));
        let count = hits.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let quit = stop.clone();
        let worker = std::thread::spawn(move || {
            let icons = Arc::new((png(64), png(16)));
            while !quit.load(Ordering::Relaxed) {
                let Ok((stream, _)) = listener.accept() else {
                    std::thread::sleep(Duration::from_millis(2));
                    continue;
                };
                // Each connection has its own thread: the browser opens some ahead of need, and one that
                // sends nothing must not hold up the others.
                let (icons, count) = (icons.clone(), count.clone());
                std::thread::spawn(move || serve(stream, &icons.0, &icons.1, &count));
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

fn serve(mut stream: TcpStream, high: &[u8], low: &[u8], hits: &AtomicUsize) {
    // On Windows an accepted socket inherits the listener's non-blocking mode. Left on, a request that
    // hasn't arrived yet reads as an error, and the browser never asks again for a dropped favicon.
    if stream.set_nonblocking(false).is_err() { return; }
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let mut request = Vec::new();
    let mut chunk = [0u8; 4096];
    while !request.windows(4).any(|w| w == b"\r\n\r\n") {
        match stream.read(&mut chunk) {
            Ok(n) if n > 0 && request.len() < 65536 => request.extend_from_slice(&chunk[..n]),
            _ => return,
        }
    }
    let text = String::from_utf8_lossy(&request);
    let path = text.split_whitespace().nth(1).unwrap_or("");
    if path == "/download" {
        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Disposition: attachment; filename=sample.txt\r\nContent-Type: text/plain\r\nContent-Length: 1048576\r\nConnection: close\r\n\r\n");
        for _ in 0..64 {
            if stream.write_all(&[b'x'; 16384]).is_err() { break; }
            std::thread::sleep(Duration::from_millis(60));
        }
        return;
    }
    let (mime, body): (&str, &[u8]) = match path {
        "/icon.png" => { hits.fetch_add(1, Ordering::Relaxed); ("image/png", high) }
        "/low.png" => ("image/png", low),
        "/unknown.png" => ("image/png", high),
        "/vector.svg" => ("image/svg+xml", b"<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16'><rect x='1' y='3' width='14' height='10' rx='2' fill='red'/><path d='M6 5L11 8L6 11Z' fill='white'/></svg>"),
        "/vector" => ("text/html", b"<head><link rel='icon' href='/vector.svg' type='image/svg+xml'></head><body>vector icon</body>"),
        "/low" => ("text/html", b"<head><link rel='icon' sizes='16x16' href='/low.png'></head><body>small icon</body>"),
        // Never still, as a video is (and with no favicon to fetch).
        "/moving" => ("text/html", b"<head><link rel='icon' href='data:,'></head><body><canvas width='700' height='500'></canvas><script>const g = document.querySelector('canvas').getContext('2d'); (function draw(t) { g.fillStyle = 'hsl(' + t / 5 + ' 80% 50%)'; g.fillRect(0, 0, 700, 500); requestAnimationFrame(draw); })(0)</script></body>"),
        "/fallback" => ("text/html", b"<head><link rel='icon' sizes='64x64' href='/unknown.png'></head><body>unbounded icon response</body>"),
        _ => ("text/html", b"<head><link rel='icon' sizes='64x64' href='/icon.png' type='image/png'></head><body>favicon fixture</body>"),
    };
    let cache = if path == "/icon.png" { "public, max-age=300" } else { "no-store" };
    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nCache-Control: {cache}\r\nConnection: close\r\n");
    if path != "/unknown.png" {
        let _ = write!(stream, "Content-Length: {}\r\n", body.len());
    }
    let _ = write!(stream, "\r\n");
    let _ = stream.write_all(body);
}
