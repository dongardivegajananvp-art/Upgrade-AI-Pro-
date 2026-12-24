# FYERS GitHub organisation rename audit

Date: 2026-12-13

## Decision

No runtime or dependency migration is required in this repository for the FYERS organisation rename notice.

## Repository evidence

- The application consumes the FYERS Node SDK from npm as the pinned dependency `fyers-api-v3@2.5.0`.
- Production code imports the SDK by its npm package name; it does not import a GitHub-hosted Java, Go, or C SDK.
- The repository tree contains no Postman collection or environment export, and no vendored FYERS sample repository or AI Skill package.
- A repository-wide source/configuration scan is added in this PR to prevent reintroduction of links or references to the retired FYERS GitHub organisation name.

## Deliberately not changed

- No SDK version update: the notice changes GitHub organisation URLs, not the npm package contract. A version change would be unrelated and could introduce avoidable runtime risk.
- No FYERS authentication, REST, WebSocket, subscription, scanner, strategy, freshness, risk, or paper-trading changes.
- No Git remote update: the application's own repository is not hosted under the FYERS organisation.
- No Render environment, deployment, or production configuration changes.

## External/local items not represented in this repository

Any separately maintained local clone of a FYERS sample repository, downloaded Postman collection/environment, or separately installed AI Skill must be checked by its owner if one is in use. None is represented by tracked repository files.

## Merge policy

This is an audit/guard-only PR. Keep it unmerged and do not deploy it unless a later verified requirement makes the change necessary.
