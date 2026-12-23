#!/usr/bin/env bash
# Run after a failed release: delete the package's release tag at HEAD if its
# version is not on npm, so the next release run retries that version instead
# of treating it as released.
# Usage: untag-unpublished.sh <packageDir>
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

package_dir="$1"
name=$(node -p "require('./$package_dir/package.json').name")
tag_format=$(node --input-type=module -e "const { default: c } = await import('./$package_dir/.releaserc.mjs'); console.log(c.tagFormat);")
prefix="${tag_format%%\$\{version\}*}"

"$script_dir/git-retry.sh" fetch --tags --force origin
for tag in $(git tag --points-at HEAD --list "${prefix}*"); do
  version="${tag#"$prefix"}"
  if npm view "$name@$version" version >/dev/null 2>&1; then
    echo "$name@$version is on npm; keeping $tag."
  else
    echo "$name@$version is not on npm; deleting $tag."
    "$script_dir/git-retry.sh" push origin ":refs/tags/$tag"
  fi
done
