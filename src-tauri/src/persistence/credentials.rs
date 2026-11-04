//! Secrets live in Windows Credential Manager, which protects them with the
//! user's login through DPAPI. They are never written to the settings file and
//! never reach the frontend.

use crate::error::{AppError, AppResult};
use windows::core::{HSTRING, PWSTR};
use windows::Win32::Foundation::{ERROR_NOT_FOUND, WIN32_ERROR};
use windows::Win32::Security::Credentials::{
    CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_FLAGS, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
};

fn wide(target: &str) -> HSTRING {
    HSTRING::from(target)
}

fn is_not_found(e: &windows::core::Error) -> bool {
    e.code() == WIN32_ERROR(ERROR_NOT_FOUND.0).to_hresult()
}

pub fn store(target: &str, secret: &str) -> AppResult<()> {
    let target_w = wide(target);
    let mut blob = secret.as_bytes().to_vec();
    let credential = CREDENTIALW {
        Flags: CRED_FLAGS(0),
        Type: CRED_TYPE_GENERIC,
        TargetName: PWSTR(target_w.as_ptr() as *mut _),
        CredentialBlobSize: blob.len() as u32,
        CredentialBlob: blob.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    unsafe { CredWriteW(&credential, 0) }
        .map_err(|e| AppError::new("credential_store", format!("Windows could not save the credential: {e}")))
}

pub fn read(target: &str) -> AppResult<Option<String>> {
    let target_w = wide(target);
    let mut pointer = std::ptr::null_mut();
    match unsafe { CredReadW(&target_w, CRED_TYPE_GENERIC, None, &mut pointer) } {
        Ok(()) => {
            let secret = unsafe {
                let credential = &*pointer;
                let bytes = std::slice::from_raw_parts(credential.CredentialBlob, credential.CredentialBlobSize as usize);
                let text = String::from_utf8_lossy(bytes).into_owned();
                CredFree(pointer as *const _);
                text
            };
            Ok(Some(secret))
        }
        Err(e) if is_not_found(&e) => Ok(None),
        Err(e) => Err(AppError::new("credential_store", format!("Windows could not read the credential: {e}"))),
    }
}

pub fn delete(target: &str) -> AppResult<()> {
    let target_w = wide(target);
    match unsafe { CredDeleteW(&target_w, CRED_TYPE_GENERIC, None) } {
        Ok(()) => Ok(()),
        Err(e) if is_not_found(&e) => Ok(()),
        Err(e) => Err(AppError::new("credential_store", format!("Windows could not delete the credential: {e}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_reads_replaces_and_deletes() {
        let target = format!("SIDEPLAY/test/{}", std::process::id());
        assert_eq!(read(&target).unwrap(), None);
        store(&target, "first").unwrap();
        assert_eq!(read(&target).unwrap().as_deref(), Some("first"));
        store(&target, "second").unwrap();
        assert_eq!(read(&target).unwrap().as_deref(), Some("second"));
        delete(&target).unwrap();
        assert_eq!(read(&target).unwrap(), None);
        delete(&target).unwrap();
    }
}
