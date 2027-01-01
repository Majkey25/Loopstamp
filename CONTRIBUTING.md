# Contributing to Loopstamp

Use a small public clip or generated test pattern for examples. Screen recordings can contain customer data, notifications or account names. Do not attach private material to an issue.

Describe the input dimensions, browser, operating system, trim range, frame rate and size limit. Include what you expected and what actually happened.

## Check a change

1. Install Node.js 24 and Chrome. Run `npm ci --ignore-scripts`.
2. Run `npm test`. The engine tests load the real WASM module. The media and planning tests use controlled substitutes.
3. Run `npm run offline` and `npm run browser`. The browser checks run against the resulting HTML and use a generated canvas as their recording source.
4. For a Blood change, follow the [rebuild instructions](docs/encoder.md). Include the updated WASM and a regression test that decodes the resulting GIF.

Keep the application usable without external resources. Respect reduced motion, keyboard navigation and a narrow screen. Check the actual downloaded file when changing rendering, timing or size fitting.
