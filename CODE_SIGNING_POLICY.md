# Code signing policy

This page describes how Uptier BYOE release binaries are built and
signed, and who is responsible for each step. It is the code signing
policy for the project for the purposes of the SignPath Foundation
free code signing program for open source projects.

## Status

Signing is being set up and is not active yet. Until the first signed
release is published, Windows installers are unsigned and Windows
SmartScreen may warn about an unrecognized app. This page will be
updated when the first signed release ships. Do not treat any
installer as signed unless Windows shows a valid digital signature
for it (right-click the file, Properties, Digital Signatures) and its
SHA-256 matches the published `SHA256SUMS-windows.txt`.

Once signing is active, this attribution applies to signed Windows
releases:

> Free code signing provided by SignPath.io, certificate by SignPath Foundation.

## What is signed

The Windows NSIS installer (`Uptier.BYOE.Setup.<version>.exe`) and the
application executable inside it are signed with an Authenticode
certificate issued to the SignPath Foundation, through the SignPath
signing service. macOS and Linux installers are not covered by this
policy; macOS signing and notarization are a separate Apple process.

## Build origin

Release installers are built only from the public source code in
this repository, by the public `Release build (public)` GitHub
Actions workflow, on GitHub-hosted runners. The workflow is started
manually for a release; it runs the test suite, builds the
installers, uploads them as run artifacts, and submits the Windows
installer artifact to SignPath. SignPath verifies the artifact's
origin (repository, workflow, and commit) before signing, so a
signed installer is traceable to the exact public commit and
workflow run that produced it. Binaries built on a developer machine
or in any private repository are never signed and never published
as releases.

## Roles

The following people hold these roles. A signing request is approved
manually for every release; there is no automatic signing.

- **Authors** — write and commit the source code that goes into a
  release: [AUTHOR NAME(S) — to be filled in before the SignPath
  Foundation application is submitted].
- **Reviewers** — review changes before they are included in a
  release: [REVIEWER NAME(S) — to be filled in before the SignPath
  Foundation application is submitted].
- **Approvers** — approve each SignPath signing request for a
  release, after checking the version, the source commit, and the
  workflow run: [APPROVER NAME(S) — to be filled in before the
  SignPath Foundation application is submitted].

All SignPath accounts used for this project use multi-factor
authentication (MFA). The SignPath API token used by the workflow is
stored only as a GitHub Actions secret and is never committed to
source control.

## Release process

1. The source for the release is published in this repository.
2. The maintainer manually starts the public release-build workflow.
3. The workflow builds the installers from that source and submits
   the Windows installer to SignPath.
4. An approver reviews and manually approves the signing request in
   SignPath.
5. The signed installer, the other platform installers from the same
   run, and their SHA-256 checksums are published in the downloads
   repository, https://github.com/up-tier/byoe-release/releases.

## Privacy

Uptier BYOE is a local-first desktop application. Portfolio data and
brokerage credentials stay on the user's device; the application
does not send them to a server operated by this project. Network
requests go to the brokerage and market-data services the user
configures. The privacy policy for the project is published at
[PRIVACY POLICY URL — to be filled in before the SignPath Foundation
application is submitted].

## Reporting misuse or a compromised release

If you believe a signed Uptier BYOE binary is malicious, was not
built from the public source, or that signing credentials have been
compromised, contact the maintainer immediately using the contact
information in [SECURITY.md](SECURITY.md), and do not run the
binary. If a signing key or account is compromised, signing will be
stopped, SignPath will be notified so the certificate can be
revoked, and a notice will be published with the affected versions
and checksums.
