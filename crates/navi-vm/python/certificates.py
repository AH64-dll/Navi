import shutil
import subprocess
import tempfile
from pathlib import Path


def issue(root: Path) -> None:
    root = Path(root)
    root.mkdir(mode=0o700)

    def run(*args: str) -> None:
        subprocess.run(["openssl", *args], check=True, capture_output=True, timeout=15)

    with tempfile.TemporaryDirectory() as td:
        d = Path(td)
        run(
            "genpkey",
            "-algorithm",
            "EC",
            "-pkeyopt",
            "ec_paramgen_curve:P-256",
            "-out",
            str(d / "ca.key"),
        )
        run(
            "req",
            "-x509",
            "-new",
            "-key",
            str(d / "ca.key"),
            "-days",
            "1",
            "-subj",
            "/CN=navi-ca",
            "-out",
            str(d / "ca.pem"),
            "-addext",
            "basicConstraints=critical,CA:TRUE",
            "-addext",
            "keyUsage=critical,keyCertSign,cRLSign",
        )

        specs = {
            "guest": ("guest.navi.invalid", "DNS:guest.navi.invalid", "serverAuth"),
            "host": ("host", None, "clientAuth"),
        }
        for name, (cn, san, eku) in specs.items():
            out = root / name
            out.mkdir(mode=0o700)
            key, csr, ext = d / f"{name}.key", d / f"{name}.csr", d / f"{name}.ext"

            run(
                "genpkey",
                "-algorithm",
                "EC",
                "-pkeyopt",
                "ec_paramgen_curve:P-256",
                "-out",
                str(key),
            )
            run("req", "-new", "-key", str(key), "-subj", f"/CN={cn}", "-out", str(csr))

            lines = [
                "basicConstraints=critical,CA:FALSE",
                "keyUsage=critical,digitalSignature",
                f"extendedKeyUsage={eku}",
            ]
            if san:
                lines.append(f"subjectAltName={san}")
            ext.write_text("\n".join(lines) + "\n")

            run(
                "x509",
                "-req",
                "-in",
                str(csr),
                "-CA",
                str(d / "ca.pem"),
                "-CAkey",
                str(d / "ca.key"),
                "-CAcreateserial",
                "-days",
                "1",
                "-extfile",
                str(ext),
                "-out",
                str(out / "cert.pem"),
            )

            shutil.copy2(d / "ca.pem", out / "ca.pem")
            shutil.copy2(key, out / "key.pem")
            (out / "key.pem").chmod(0o600)
