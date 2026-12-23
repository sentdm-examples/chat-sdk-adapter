# Security policy

## Reporting a vulnerability

Report security problems privately through the repository's Security tab, using "Report a vulnerability". Do not open a public issue. The maintainers answer within a few days.

## What is checked automatically

- Dependabot opens pull requests for outdated and vulnerable npm packages, GitHub Actions and the Docker base image every week.
- `npm audit` runs in CI and fails the build on a high or critical advisory.
- A dependency review runs on every pull request and fails it when a new package carries a high severity advisory.
- CodeQL scans the TypeScript and JavaScript code on every push and every week. The `tests/` folder is excluded.
- GitHub secret scanning and push protection block commits that contain API keys or signing secrets.
- Biome lints for common bugs and unsafe patterns. The prose check rejects dashes, stock phrases and placeholder names. A test fails when the tree holds a signing secret, a key or a phone number outside the fictional range.

## Secrets

The adapter reads `SENT_DM_API_KEY` and `SENT_DM_WEBHOOK_SECRET` from the environment, or from the options of `createSentAdapter`. Never commit `.env`. If a key is exposed, rotate it in the Sent dashboard first and then update the environment. To rotate the signing secret of a webhook without refusing deliveries, give the adapter both secrets, separated by commas, until Sent has switched.

The key and the secret are never logged and never sent to a browser. The example console shows no key and no secret.

## What the adapter checks on a webhook

A webhook is read only when its signature matches over the raw bytes with one of the configured secrets and its timestamp is within five minutes of the clock. A request that fails either check, or has no signature headers, is answered 401 with the same body, and nothing in it is read. An event that names another account is acknowledged and ignored. Reports about a gap in this are in scope for this policy.
