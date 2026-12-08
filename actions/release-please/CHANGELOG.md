# Changelog

## [0.5.1](https://github.com/TrogonStack/github-actions/compare/release-please@v0.5.0...release-please@v0.5.1) (2026-12-08)


### Bug Fixes

* **release-please:** Tag a Go binary without its own go.mod by name ([#61](https://github.com/TrogonStack/github-actions/issues/61)) ([4552065](https://github.com/TrogonStack/github-actions/commit/4552065c73696210035606c569f9fc5e4cdb4e46))

## [0.5.0](https://github.com/TrogonStack/github-actions/compare/release-please@v0.4.0...release-please@v0.5.0) (2026-12-07)


### ⚠ BREAKING CHANGES

* **release-please:** reject release tags outside the shared format ([#58](https://github.com/TrogonStack/github-actions/issues/58))

### Features

* **release-please:** Allow a legacy v&lt;version&gt; tag by explicit opt-in ([#60](https://github.com/TrogonStack/github-actions/issues/60)) ([704a521](https://github.com/TrogonStack/github-actions/commit/704a521cd91ebc6643a20de03c76f4b72e2e4c2b))
* **release-please:** Reject release tags outside the shared format ([#58](https://github.com/TrogonStack/github-actions/issues/58)) ([e44cf47](https://github.com/TrogonStack/github-actions/commit/e44cf47188dda775e1e4d42ce2dee357424f1cef))

## [0.4.0](https://github.com/TrogonStack/github-actions/compare/release-please@v0.3.0...release-please@v0.4.0) (2026-12-07)


### ⚠ BREAKING CHANGES

* **release-please:** the `require-initial-version` input is removed. Every package must set `initial-version`, or the configuration must set it once at the top level.

### Features

* **release-please:** Force the release:pending and release:tagged labels ([#56](https://github.com/TrogonStack/github-actions/issues/56)) ([f80a343](https://github.com/TrogonStack/github-actions/commit/f80a343d4d68ef877ea3b2ce0e5379d114b1024b))
* **release-please:** Require initial-version with no opt-out ([#54](https://github.com/TrogonStack/github-actions/issues/54)) ([b9a38bb](https://github.com/TrogonStack/github-actions/commit/b9a38bb46433c6e3d85295aa70fa4255b61ab0c2))


### Bug Fixes

* **release-please:** Stop relabeling existing pull requests ([#57](https://github.com/TrogonStack/github-actions/issues/57)) ([16a95e0](https://github.com/TrogonStack/github-actions/commit/16a95e02c31e61f2e229b90b1909297931c89e00))

## [0.3.0](https://github.com/TrogonStack/github-actions/compare/release-please@v0.2.0...release-please@v0.3.0) (2026-12-06)


### ⚠ BREAKING CHANGES

* **release-please:** `signoff` in .github/release-please-config.json now fails the action, and `token` must be a GitHub App installation token other than github.token.

### Features

* **release-please:** Require a GitHub App token and reject signoff ([#48](https://github.com/TrogonStack/github-actions/issues/48)) ([a31caf2](https://github.com/TrogonStack/github-actions/commit/a31caf23e04040838cf04acbf360bcfc297c21cf))

## [0.2.0](https://github.com/TrogonStack/github-actions/compare/release-please@v0.1.0...release-please@v0.2.0) (2026-11-02)


### Features

* **release-please:** Require minor bumps before 1.0 ([#25](https://github.com/TrogonStack/github-actions/issues/25)) ([96fc613](https://github.com/TrogonStack/github-actions/commit/96fc613b8e47f381bab647f4cbf49b827de2c981))

## [0.1.0](https://github.com/TrogonStack/github-actions/compare/release-please@v0.0.3...release-please@v0.1.0) (2026-10-06)


### Features

* **release-please:** Prevent release policy drift ([#16](https://github.com/TrogonStack/github-actions/issues/16)) ([277b0e2](https://github.com/TrogonStack/github-actions/commit/277b0e27a1e5204917f22bc6e8200494bd4268a4))

## [0.0.3](https://github.com/TrogonStack/github-actions/compare/release-please@v0.0.2...release-please@v0.0.3) (2026-10-03)


### Features

* **release-please:** Require initial-version on every package ([#14](https://github.com/TrogonStack/github-actions/issues/14)) ([c8c681c](https://github.com/TrogonStack/github-actions/commit/c8c681c7b0d8a0a69be72b5ad1dfa8bd471a8c17))

## [0.0.2](https://github.com/TrogonStack/github-actions/compare/release-please@v0.0.1...release-please@v0.0.2) (2026-09-22)


### Features

* **release-please:** Add release-please action ([#6](https://github.com/TrogonStack/github-actions/issues/6)) ([17a1397](https://github.com/TrogonStack/github-actions/commit/17a1397456b2bbe5aed9cbba721205448c1199ce))
