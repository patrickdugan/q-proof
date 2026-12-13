Run from `core/` (it has tsx and the core's dependencies):

    cd ../../core && npm ci && cd ../companion-ios/engine && npm ci && npm run build
    cd ../../core && node --import tsx --test ../companion-ios/engine/test/engine.test.ts
