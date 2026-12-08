---
'solana-mobile': minor
---

Add `publish` to publish a release of an app to the Solana dApp Store, replacing `dapp-store publish` from
`@solana-mobile/dapp-store-cli`.

- `publish <apk> --whats-new <text> --keypair <path>` uploads a local APK to the publisher portal, or hands the portal an
  HTTPS URL to fetch it from, waits for the portal to process it, signs the release NFT mint, collection verification and
  attestation transactions the portal prepares after checking them, and submits the release for review.
- The portal API key is read from `DAPP_STORE_API_KEY`, from stdin with `--api-key-stdin`, or prompted for unechoed.
  `DAPP_STORE_PORTAL_URL` or `--portal-url` select another portal; `--local-dev` allows a localhost portal over HTTP.
- The signer's SOL balance is checked on mainnet (or `--rpc-url`) before anything is sent to the portal, and a signer
  that is not the app's owner wallet is refused.
- `publish resume --release-id <id>` (or `--session-id <id>`) continues a publication from the last step the portal
  recorded; a failed publication prints that command along with the release id, and a release that failed before
  submission is cleaned up in the portal.
