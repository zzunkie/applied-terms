#!/bin/sh
# Prints public/sample/order-form.html to public/sample/order-form.pdf with headless Chrome.
set -e
cd "$(dirname "$0")/.."
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
"$CHROME" --headless=new --disable-gpu --no-pdf-header-footer \
  --print-to-pdf="$PWD/public/sample/order-form.pdf" "file://$PWD/public/sample/order-form.html" 2>/dev/null
ls -la public/sample/order-form.pdf
