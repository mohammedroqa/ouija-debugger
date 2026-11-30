#!/bin/bash
set -e

echo "=== Ouija Debugger Baseline Verification ==="

# Check directory structure
echo "Checking directory structure..."
REQUIRED_DIRS=("infra" "services" "services/hello" "services/victim" "services/ingest" "services/api" "services/diagnose" "services/shared" "scripts" "web")
MISSING=()
for dir in "${REQUIRED_DIRS[@]}"; do
  if [ ! -d "$dir" ]; then
    MISSING+=("$dir")
  fi
done

if [ ${#MISSING[@]} -gt 0 ]; then
  echo "MISSING DIRECTORIES: ${MISSING[*]}"
  exit 1
fi
echo "✓ All required directories present"

# Check CDK synth
echo "Checking CDK synth..."
cd infra
npx cdk synth > /dev/null 2>&1
if [ $? -eq 0 ]; then
  echo "✓ CDK synth successful"
else
  echo "✗ CDK synth failed"
  exit 1
fi
cd ..

# Check API endpoint if deployed
echo "Checking API endpoint..."
if [ -n "$API_URL" ]; then
  RESPONSE=$(curl -s -w "\n%{http_code}" "${API_URL}/hello" 2>/dev/null || echo "000")
  HTTP_CODE=$(echo "$RESPONSE" | tail -n1)
  BODY=$(echo "$RESPONSE" | sed '$d')
  
  if [ "$HTTP_CODE" = "200" ]; then
    echo "✓ /hello returns 200 OK"
    echo "  Response: $BODY"
  else
    echo "✗ /hello failed with HTTP $HTTP_CODE"
  fi
else
  echo "⚠ API_URL not set - skipping smoke test"
fi

echo "=== Baseline verification complete ==="
