use anyhow::Result;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use rustls::server::WebPkiClientVerifier;
use rustls::{
    ClientConfig, ClientConnection, RootCertStore, ServerConfig, ServerConnection, StreamOwned,
};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Arc;

fn certs(dir: &Path, file: &str) -> Result<Vec<CertificateDer<'static>>> {
    Ok(CertificateDer::pem_file_iter(dir.join(file))?
        .collect::<std::result::Result<Vec<_>, _>>()?)
}

fn key(dir: &Path) -> Result<PrivateKeyDer<'static>> {
    Ok(PrivateKeyDer::from_pem_file(dir.join("key.pem"))?)
}

fn roots(dir: &Path) -> Result<RootCertStore> {
    let mut store = RootCertStore::empty();
    for cert in CertificateDer::pem_file_iter(dir.join("ca.pem"))? {
        store.add(cert?)?;
    }
    Ok(store)
}

pub fn client<T: Read + Write>(stream: T, dir: &Path) -> Result<impl Read + Write + use<T>> {
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .with_root_certificates(roots(dir)?)
        .with_client_auth_cert(certs(dir, "cert.pem")?, key(dir)?)?;
    let conn = ClientConnection::new(
        Arc::new(config),
        ServerName::try_from("guest.navi.invalid")?,
    )?;
    Ok(StreamOwned::new(conn, stream))
}

pub fn server<T: Read + Write>(stream: T, dir: &Path) -> Result<impl Read + Write + use<T>> {
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let verifier =
        WebPkiClientVerifier::builder_with_provider(Arc::new(roots(dir)?), provider.clone())
            .build()?;
    let config = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .with_client_cert_verifier(verifier)
        .with_single_cert(certs(dir, "cert.pem")?, key(dir)?)?;
    let conn = ServerConnection::new(Arc::new(config))?;
    Ok(StreamOwned::new(conn, stream))
}
