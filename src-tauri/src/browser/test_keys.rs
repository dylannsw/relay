//! Real key presses, for the desktop tests alone. Relay itself never sends input (tests/security.rs).

/// Presses Escape as the keyboard does, in `window` only.
pub fn press_escape(window: windows_sys::Win32::Foundation::HWND) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VK_ESCAPE};
    use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    assert_eq!(unsafe { GetForegroundWindow() }, window, "another window has the keyboard");
    let key = |flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VK_ESCAPE, wScan: 1, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    };
    let keys = [key(0), key(KEYEVENTF_KEYUP)];
    assert_eq!(unsafe { SendInput(2, keys.as_ptr(), std::mem::size_of::<INPUT>() as i32) }, 2);
}
