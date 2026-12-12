# First npm release

1. Wait for CI on the release commit. Download the `npm-package` artifact and
   extract `payload-view-counter.tgz`.
2. With npm 2FA enabled, run `npm publish ./payload-view-counter.tgz --access public`.
3. Create the GitHub release and tag `v1.0.0` on the same commit. This tag enables
   the Release Please workflow for future changes.
4. In npm Trusted Publishing, authorize `mobeigi/payload-view-counter` and
   `release.yml` for direct publishing. Configure this shortly before the first
   automated release so the npm trust configuration does not expire.

GitHub Actions must be allowed to create release PRs. After merging a release PR,
the workflow tests the tagged version and publishes the verified archive. Rerun
failed jobs if the tag was created but publishing failed.
