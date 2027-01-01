use super::Result;
use base64::{engine::general_purpose::STANDARD_NO_PAD as B64, Engine};
use ring::{
    aead::{self, Aad, LessSafeKey, Nonce, UnboundKey},
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use std::{ffi::c_void, fs, io::Write, path::Path, ptr::null_mut};
#[repr(C)]
struct Blob {
    len: u32,
    data: *mut u8,
}
#[link(name = "crypt32")]
extern "system" {
    fn CryptProtectData(
        b: *const Blob,
        s: *const u16,
        e: *const Blob,
        r: *mut c_void,
        p: *mut c_void,
        f: u32,
        o: *mut Blob,
    ) -> i32;
    fn CryptUnprotectData(
        b: *const Blob,
        s: *mut *mut u16,
        e: *const Blob,
        r: *mut c_void,
        p: *mut c_void,
        f: u32,
        o: *mut Blob,
    ) -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    fn LocalFree(p: *mut c_void) -> *mut c_void;
}
fn protect(mut bytes: Vec<u8>, seal: bool) -> Result<Vec<u8>> {
    if bytes.is_empty() || bytes.len() > 64 * 1024 {
        return Err("key size".into());
    }
    let i = Blob {
        len: bytes.len() as u32,
        data: bytes.as_mut_ptr(),
    };
    let mut o = Blob {
        len: 0,
        data: null_mut(),
    };
    // CRYPTPROTECT_UI_FORBIDDEN、現在の Windows ユーザーだけ。OS の領域をコピー後に解放。
    unsafe {
        let ok = if seal {
            CryptProtectData(
                &i,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
                1,
                &mut o,
            )
        } else {
            CryptUnprotectData(
                &i,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
                1,
                &mut o,
            )
        };
        bytes.fill(0);
        if ok == 0 || o.data.is_null() {
            return Err("DPAPI".into());
        }
        let buf = std::slice::from_raw_parts_mut(o.data, o.len as usize);
        let copy = buf.to_vec();
        buf.fill(0);
        LocalFree(o.data.cast());
        Ok(copy)
    }
}
/// 小さなデータ（64 KB まで）を、この Windows のユーザーだけが読める形にする・戻す
pub fn seal_local(bytes: &[u8]) -> Result<Vec<u8>> {
    protect(bytes.to_vec(), true)
}
pub fn unseal_local(bytes: &[u8]) -> Result<Vec<u8>> {
    protect(bytes.to_vec(), false)
}
pub fn random<const N: usize>() -> Result<[u8; N]> {
    let mut b = [0; N];
    SystemRandom::new().fill(&mut b).map_err(|_| "random")?;
    Ok(b)
}
pub fn id() -> Result<String> {
    Ok(hex(&random::<16>()?))
}
fn hex(b: &[u8]) -> String {
    const CH: &[u8] = b"0123456789abcdef";
    b.iter()
        .flat_map(|v| [CH[(v >> 4) as usize] as char, CH[(v & 15) as usize] as char])
        .collect()
}
pub struct Keys {
    body: LessSafeKey,
    index: hmac::Key,
}
impl Keys {
    pub fn load(root: &Path) -> Result<Self> {
        let file = root.join("key.dpapi");
        if !file.exists() {
            if root.join("memory.db").exists() || root.join("backup.db").exists() {
                return Err("key unavailable".into());
            }
            let b = protect(random::<64>()?.to_vec(), true)?;
            let mut f = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(file.as_path())
                .map_err(|_| "key create")?;
            f.write_all(&b)
                .and_then(|_| f.sync_all())
                .map_err(|_| "key write")?;
        }
        let mut bytes = protect(fs::read(file).map_err(|_| "key read")?, false)?;
        if bytes.len() != 64 {
            return Err("key size".into());
        }
        let body =
            LessSafeKey::new(UnboundKey::new(&aead::AES_256_GCM, &bytes[..32]).map_err(|_| "AES")?);
        let index = hmac::Key::new(hmac::HMAC_SHA256, &bytes[32..]);
        bytes.fill(0);
        Ok(Self { body, index })
    }
    pub fn file_mac(&self, path: &Path) -> Result<String> {
        use std::io::Read;
        let mut file = fs::File::open(path).map_err(|_| "backup missing")?;
        let mut c = hmac::Context::with_key(&self.index);
        c.update(b"snapshot/v1\0");
        let mut buf = vec![0u8; 65536];
        loop {
            let n = file.read(&mut buf).map_err(|_| "backup read")?;
            if n == 0 {
                break;
            }
            c.update(&buf[..n]);
        }
        Ok(hex(c.sign().as_ref()))
    }
    pub fn mac(&self, s: &str) -> String {
        hex(&hmac::sign(&self.index, s.as_bytes()).as_ref()[..16])
    }
    pub fn seal(&self, ad: &str, s: &str) -> Result<String> {
        let n = random::<12>()?;
        let mut v = s.as_bytes().to_vec();
        self.body
            .seal_in_place_append_tag(Nonce::assume_unique_for_key(n), Aad::from(ad), &mut v)
            .map_err(|_| "encrypt")?;
        Ok(B64.encode([n.as_slice(), &v].concat()))
    }
    pub fn open(&self, ad: &str, b: &str) -> Result<String> {
        let mut v = B64.decode(b).map_err(|_| "ciphertext")?;
        if v.len() < 28 {
            return Err("ciphertext".into());
        }
        let (n, m) = v.split_at_mut(12);
        let text = self
            .body
            .open_in_place(
                Nonce::try_assume_unique_for_key(n).map_err(|_| "nonce")?,
                Aad::from(ad),
                m,
            )
            .map_err(|_| "authentication")?;
        String::from_utf8(text.to_vec()).map_err(|_| "text".into())
    }
}
