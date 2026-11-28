# Main branch release gate

On 29 November 2026 (Malaysia time), the GitHub branches API reported protected=false and commit 5d5e443d13328a07a71810cd90eb3a9785a3c902 for main. The collaborators API returned one collaborator with push permission. The repository is owned by an individual. git ls-tree showed no CODEOWNERS file at the main revision.

The release policy in docs/CI_AND_BRANCH_PROTECTION.md requires independent approval on sensitive changes, passing up-to-date docs-contract and runtime-required jobs, and restrictions on direct, force and deletion operations. Enabling enforced approval before an additional reviewer can approve would strand pull requests authored by the sole writer. The maintainer must nominate an eligible second reviewer, confirm write access and authorize the branch rule. The CODEOWNERS assignment also requires an actual GitHub reviewer name. Repository settings and access were inspected read-only.

Read-only verification commands:

    gh api repos/NgohCH/HELPInsights/branches/main --jq '{protected,sha:.commit.sha}'
    gh api repos/NgohCH/HELPInsights/collaborators --paginate --jq '[.[] | select(.permissions.push == true)] | length'
    git ls-tree -r --name-only main

This release gate is independent of synthetic development evidence.
