# DevCrew Corporate installers

Use the [release quality gates](./release-quality-gates.md) for every candidate.
Record the build profile and artifact hashes separately. The default and
Corporate builds share output filenames, so keep their artifacts isolated.

The Corporate build uses the same source tree as default DevCrew and pins
`ORCA_BUILD_PROFILE=corporate` throughout the desktop build and packaging steps.

## Local/Test Builds

For Windows, run the Corporate build on a Windows x64 host.

```powershell
pnpm run build:win:corporate
```

Check the generated NSIS installer.

```text
dist/devcrew-windows-setup.exe
```

For macOS, use the local Corporate build.

```bash
pnpm run build:mac:corporate
```

Check the DMG for each built architecture. The full macOS target list also
includes ZIPs. Record their actual names and hashes if used.

```text
dist/devcrew-macos-arm64.dmg
dist/devcrew-macos-x64.dmg
```

The macOS command uses the existing local macOS build path, including local build-version
stamping. Build output depends on the host and installed native toolchains. Runtime validation for
x64 still requires an Intel Mac or a valid x64 execution environment.

## Product Identity

The default profile uses these [packaging settings](../../config/electron-builder.config.cjs).

```text
Product: DevCrew
App ID: com.stablyai.orca
Windows installer: devcrew-windows-setup.exe
macOS DMG: devcrew-macos-${arch}.dmg
```

Corporate packaging uses a separate application ID.

```text
Product: DevCrew
App ID: dev.orca.secure-lite
Windows installer: devcrew-windows-setup.exe
macOS DMG: devcrew-macos-${arch}.dmg
```

Corporate packagers can override the display name and application ID in the
build environment. The configured installer filenames remain the same.

```bash
ORCA_CORPORATE_PRODUCT_NAME="Secure Orca Lite Preview" \
ORCA_CORPORATE_APP_ID="dev.example.secure-orca-lite-preview" \
pnpm run build:mac:corporate
```

The equivalent Windows build uses PowerShell.

```powershell
$env:ORCA_CORPORATE_PRODUCT_NAME = 'Secure Orca Lite Preview'
$env:ORCA_CORPORATE_APP_ID = 'dev.example.secure-orca-lite-preview'
pnpm run build:win:corporate
```

Do not commit company domains, hostnames, account IDs, certificates, passwords, or internal
distribution settings.

## Profile Guarantee

The corporate package scripts set `ORCA_BUILD_PROFILE=corporate` before any desktop build or
electron-builder packaging step runs. The electron-builder `afterPack` hook stamps the packaged CLI
metadata with `orcaBuildProfile`. A packaged corporate CLI treats that marker as monotonic: runtime
environment variables cannot downgrade it to `default`.

## Production Signing Requirements

Local/test Windows installers may be unsigned. Users should expect Windows SmartScreen or unknown
publisher warnings for unsigned local artifacts.

Production Windows distribution requires the existing SignPath-based signing flow or equivalent
Authenticode signing for:

- packaged PE binaries inside `dist/win-unpacked`
- the NSIS uninstaller captured by the existing electron-builder sign hook
- the final NSIS installer

No signing tokens, certificates, or private keys belong in the repository.

Local/test macOS builds may be ad-hoc or unsigned. Gatekeeper may block or warn on first launch,
especially when the artifact is copied between machines.

Production macOS distribution requires:

- Developer ID Application certificate (`CSC_LINK`, `CSC_KEY_PASSWORD`)
- Apple notarization credentials (`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`)
- hardened runtime enabled through `ORCA_MAC_RELEASE=1`
- notarization and stapling performed by electron-builder's release path

Use `pnpm run build:mac:release` for the existing production macOS release path after the required
credentials are present. To produce a production corporate macOS package, run the same release path
with `ORCA_BUILD_PROFILE=corporate` and any public-safe corporate identity overrides supplied by
the secure build environment.
