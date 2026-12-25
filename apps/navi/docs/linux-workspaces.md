# Choose where Navi works on Linux

Keep the extracted application directory. The installed launcher uses the UI and workspace helper inside that directory.

With a matching executable from the Linux release, use `python3 apps/navi/scripts/install.py --binary /absolute/path/to/navid --no-start` from the project root. To build from source instead, omit `--binary`. Installing does not start or enable any user service, run optional sandbox setup or download a browser. The source build may fetch Cargo dependencies. An existing installation's enabled services are not disabled or restarted by this installer.

Open **Navi Station** in your application menu or run `~/.local/bin/navi`. Choose the scope each time:

- **Sandbox:** a named, persistent **default** profile, not a new operating system. The launcher checks whether the kernel can establish the boundary. If bubblewrap is missing, it offers to install the distribution package. **Not now** does not fetch anything, start a workspace or create its profile. If isolation is blocked by the kernel, installing a package again won't help: the chooser stays open. A verified private station has an explicit local browser test (requires Firefox/Firefox ESR), a separate manual browser, and a Stop button that leaves its profile on disk. The test's click-to-readback timing excludes browser startup.
- **This PC:** choose this explicitly to connect to the personal station. It does not download sandbox tools or attach your desktop merely by opening. Browser actions require you to attach the target tab using the extension. A local agent needs its own installed client and any necessary login. Opening a new station is not proof that a particular agent is authenticated.

GUI prerequisites: Linux graphical login, Python 3 with PyGObject and GTK 3. The full This PC window also requires WebKit2GTK 4.1 with its introspection bindings, tmux, and a systemd user session. The release includes no model weights. No Windows or macOS runtime is implied.

For testing on a disposable Linux desktop, choose Sandbox, click **Test browser**, and read the result. A failure or missing dependency does not switch to This PC. Close normally to keep the private station running, or choose **Stop sandbox** to shut it down without deleting the profile. Treat a missing readback or a blocked namespace as **not verified**, not as a passed browser or isolation test.

## Optional private sign-in

In the verified Sandbox window, **Install optional browser tools…** asks separately before installing Firefox/Xephyr. **Open private browser…** asks you to type the exact public HTTPS hostnames for this session, then review and approve that list. Cancelling either dialog opens nothing. You, not an agent, enter the credentials into the nested browser. Don't type credentials into the launcher. The separate browser keeps its own cookies. It can connect to the public IP addresses resolved for your chosen names, on port 443; Firefox checks TLS. Sites can share an IP, so this is not a strict per-website firewall. If a sign-in redirect needs a different destination, close the window and explicitly review any new hosts. Close the nested window when done; grants also lapse after 30 minutes. A closed window is not proof of successful sign-in. The cloud acceptance run has not verified a real website or credentials.
