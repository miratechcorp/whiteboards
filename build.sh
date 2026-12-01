#!/bin/sh
# Copies the front-end files next to the worker as text modules.
set -e
cd "$(dirname "$0")"
cp public/index.html worker/index.txt
cp public/app.js worker/app.txt
cp public/styles.css worker/styles.txt
cp public/shapes.js worker/shapes.txt
cp public/shapes-data.js worker/shapes-data.txt
cp public/stickies.js worker/stickies.txt
cp public/storming.js worker/storming.txt
cp public/session.js worker/session.txt
