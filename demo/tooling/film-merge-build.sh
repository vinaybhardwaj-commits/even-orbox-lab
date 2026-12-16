#!/bin/bash
cd /home/eta/wt/demo-film-merge || exit 1
export NODE_ENV=production
npx tsc --noEmit > /tmp/fm-tsc.log 2>&1; echo "TSC_RC=$?"
npx next build --webpack > /tmp/fm-build.log 2>&1; echo "BUILD_RC=$?"
