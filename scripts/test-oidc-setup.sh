#!/bin/bash
# OIDC Setup Verification Script

echo "=== GitHub OIDC Setup Verification ==="
echo ""

# Check OIDC provider
echo "1. Checking OIDC Provider..."
OIDC_PROVIDER=$(aws iam list-open-id-connect-providers --query 'OpenIDConnectProviderList[0].Arn' --output text 2>/dev/null)
if [ -n "$OIDC_PROVIDER" ]; then
  echo "   ✓ OIDC Provider configured: $OIDC_PROVIDER"
else
  echo "   ✗ OIDC Provider NOT configured"
  exit 1
fi

# Check IAM role
echo ""
echo "2. Checking IAM Role..."
ROLE_NAME="ouija-github-actions-deploy-role"
ROLE_EXISTS=$(aws iam get-role --role-name "$ROLE_NAME" 2>/dev/null)
if [ -n "$ROLE_EXISTS" ]; then
  ROLE_ARN=$(aws iam get-role --role-name "$ROLE_NAME" --query 'Role.Arn' --output text)
  echo "   ✓ IAM Role configured: $ROLE_ARN"
else
  echo "   ✗ IAM Role NOT configured"
  exit 1
fi

# Check trust policy
echo ""
echo "3. Checking Trust Policy..."
TRUST_POLICY=$(aws iam get-role --role-name "$ROLE_NAME" --query 'Role.AssumeRolePolicyDocument' --output text 2>/dev/null)
if [[ "$TRUST_POLICY" == *"token.actions.githubusercontent.com"* ]]; then
  echo "   ✓ Trust policy configured for GitHub Actions"
else
  echo "   ✗ Trust policy NOT configured for GitHub Actions"
  exit 1
fi

# Check attached policies
echo ""
echo "4. Checking Attached Policies..."
POLICIES=$(aws iam list-attached-role-policies --role-name "$ROLE_NAME" --query 'AttachedPolicies[].PolicyName' --output text 2>/dev/null)
if [ -n "$POLICIES" ]; then
  echo "   ✓ Policies attached:"
  aws iam list-attached-role-policies --role-name "$ROLE_NAME" --query 'AttachedPolicies[].PolicyName' --output text 2>/dev/null | while read policy; do
    echo "     - $policy"
  done
else
  echo "   ✗ No policies attached"
fi

echo ""
echo "=== Setup Complete ==="
echo ""
echo "To configure GitHub repository secrets:"
echo "1. Go to https://github.com/your-org/ouija-debugger/settings/secrets/actions"
echo "2. Click 'New repository secret'"
echo "3. Name: AWS_OIDC_ROLE_ARN"
echo "4. Value: $ROLE_ARN"
echo ""
echo "5. (Optional) Add AWS_REGION secret if not us-east-1"
echo ""
echo "Then push to main to trigger the workflow."
