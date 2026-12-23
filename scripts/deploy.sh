#!/usr/bin/env bash
# Deploy Food Share to your AWS account. Made to be pasted into AWS CloudShell,
# which already has git, Python and the SAM CLI.
#
#   git clone https://github.com/FahadAsad10/food-share && cd food-share
#   bash scripts/deploy.sh you@example.com
#
# The email is optional: it gets an alarm if the app starts failing.
set -euo pipefail

ALERT="${1:-}"
STACK="${STACK:-food-share}"
REGION="${AWS_REGION:-$(aws configure get region || true)}"
REGION="${REGION:-eu-central-1}"

sam deploy \
  --stack-name "$STACK" \
  --region "$REGION" \
  --resolve-s3 \
  --capabilities CAPABILITY_IAM \
  --no-confirm-changeset \
  --no-fail-on-empty-changeset \
  --parameter-overrides "AlertEmail=$ALERT"

URL=$(aws cloudformation describe-stacks --stack-name "$STACK" --region "$REGION" \
  --query "Stacks[0].Outputs[?OutputKey=='AppUrl'].OutputValue" --output text)
echo
echo "Live at: $URL"
curl -fsS "${URL}" >/dev/null && echo "Health check passed."
