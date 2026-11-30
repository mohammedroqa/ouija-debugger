#!/bin/bash
set -e

# GitHub OIDC Setup Script
# Creates OIDC provider and IAM role for GitHub Actions

ACCOUNT_ID=$(aws sts get-caller-identity --query 'Account' --output text)
REGION=$(aws configure get region)
REPO_NAME=$(basename "$(pwd)")
ROLE_NAME="ouija-github-actions-deploy-role"

echo "=== GitHub OIDC Setup ==="
echo "Account ID: $ACCOUNT_ID"
echo "Region: $REGION"
echo "Repository: $REPO_NAME"
echo ""

# Step 1: Check if OIDC provider already exists
OIDC_PROVIDER_ARN=$(aws iam list-open-id-connect-providers --query 'OpenIDConnectProviderList[?contains(Url, `token.actions.githubusercontent.com`)].[Arn]' --output text 2>/dev/null)

if [ -z "$OIDC_PROVIDER_ARN" ]; then
  echo "Creating GitHub OIDC provider..."
  aws iam create-open-id-connect-provider \
    --url https://token.actions.githubusercontent.com \
    --client-id-list "sts.amazonaws.com" \
    --thumbprint-list "$(openssl s_client -servername token.actions.githubusercontent.com -showcerts </dev/null 2>/dev/null | openssl x509 -pubkey -noout | openssl pkey -pubin -outform DER | sha1 -rb 20 | cut -d' ' -f2)" || \
    aws iam create-open-id-connect-provider \
      --url https://token.actions.githubusercontent.com \
      --client-id-list "sts.amazonaws.com" \
      --thumbprint-list "a031c46782e6e6c662c2c87c76da9aa62ccabd8e"
  echo "✓ OIDC provider created"
else
  echo "✓ OIDC provider already exists: $OIDC_PROVIDER_ARN"
fi

# Step 2: Create GitHub Actions deployment role
echo ""
echo "Creating IAM role for GitHub Actions..."

# Create trust policy
cat > /tmp/oidc-trust-policy.json << EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "${OIDC_PROVIDER_ARN:-arn:aws:iam::$ACCOUNT_ID:oidc-provider/token.actions.githubusercontent.com}"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringLike": {
          "token.actions.githubusercontent.com:sub": "repo:$REPO_NAME:*"
        },
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
        }
      }
    }
  ]
}
EOF

# Check if role exists
EXISTING_ROLE=$(aws iam get-role --role-name "$ROLE_NAME" 2>/dev/null || echo "")

if [ -z "$EXISTING_ROLE" ]; then
  aws iam create-role \
    --role-name "$ROLE_NAME" \
    --assume-role-policy-document file:///tmp/oidc-trust-policy.json \
    --description "Role for GitHub Actions to deploy Ouija Debugger"
  echo "✓ IAM role created: $ROLE_NAME"
else
  # Update trust policy if role exists
  aws iam update-assume-role-policy \
    --role-name "$ROLE_NAME" \
    --policy-document file:///tmp/oidc-trust-policy.json
  echo "✓ IAM role updated: $ROLE_NAME"
fi

# Step 3: Attach required policies
echo ""
echo "Attaching policies to role..."

aws iam attach-role-policy \
  --role-name "$ROLE_NAME" \
  --policy-arn arn:aws:iam::aws:policy/PowerUserAccess

aws iam attach-role-policy \
  --role-name "$ROLE_NAME" \
  --policy-arn arn:aws:iam::aws:policy/AWSCodeDeployRoleForECS

echo "✓ Policies attached"

# Step 4: Display role ARN
echo ""
echo "=== Setup Complete ==="
ROLE_ARN="arn:aws:iam::$ACCOUNT_ID:role/$ROLE_NAME"
echo "Role ARN: $ROLE_ARN"
echo ""
echo "Add this as a GitHub repository secret:"
echo "  Name: AWS_OIDC_ROLE_ARN"
echo "  Value: $ROLE_ARN"
echo ""
echo "Optional: Also set AWS_REGION as a secret if not using us-east-1"

# Cleanup
rm -f /tmp/oidc-trust-policy.json
