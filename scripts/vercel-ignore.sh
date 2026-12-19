#!/usr/bin/env bash
#
# Vercel "Ignored Build Step".
#
# Vercel runs this before a build and reads the exit code:
#   exit 0  -> SKIP the deployment (no build)
#   exit 1  -> PROCEED with the deployment
#
# We skip the website/API deploy only when EVERY commit since the last
# successful deployment changed nothing but the native iOS app (web/ios/**).
# Any change anywhere else deploys as normal.
#
# The comparison base is VERCEL_GIT_PREVIOUS_SHA (the commit of the last
# successful deployment for this branch, provided by Vercel). Diffing only
# HEAD^..HEAD would skip a deploy when several commits are pushed at once and
# only the last one touches web/ios. Whenever the base is missing or cannot be
# resolved (first build, shallow clone, force-push) we build: when in doubt,
# deploy.
#
# Set it in Vercel: Project Settings -> Git -> Ignored Build Step ->
#   bash scripts/vercel-ignore.sh
# on the project that serves log.airdeck.ch.

set -u

BASE="${VERCEL_GIT_PREVIOUS_SHA:-}"

if [ -z "$BASE" ]; then
  echo "VERCEL_GIT_PREVIOUS_SHA is not set (first deployment?). Building."
  exit 1
fi

# Vercel clones shallowly; try to fetch the base commit if it is not present.
if ! git cat-file -e "${BASE}^{commit}" 2>/dev/null; then
  git fetch --quiet --depth=100 origin "$BASE" 2>/dev/null || true
fi
if ! git cat-file -e "${BASE}^{commit}" 2>/dev/null; then
  echo "Previous deployment commit $BASE is not available. Building."
  exit 1
fi

# `git diff --quiet` exits 0 when there is NO change in the given paths, 1 when
# there is, and >1 on error. We look at everything EXCEPT web/ios.
git diff --quiet "$BASE" HEAD -- . ':(exclude)web/ios'
status=$?
if [ "$status" -eq 0 ]; then
  echo "Only web/ios/** changed since $BASE. Skipping website/API deploy."
  exit 0
fi
if [ "$status" -eq 1 ]; then
  echo "Changes outside web/ios/** since $BASE. Deploying."
  exit 1
fi
echo "git diff failed (status $status). Building."
exit 1
