const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { DOMParser } = require('@xmldom/xmldom');
const CanvasKitInit = require('canvaskit-wasm/full');
const opentype = require('opentype.js');
const { optimize } = require('svgo');
const svgoConfig = require('../svgo.config');
const { normalizeSvg } = require('./normalize-winding');

let canvasKit;

test('normalizes SVG winding without changing fill-rule semantics', async () => {
	canvasKit = await CanvasKitInit();

	const cases = [
		{
			name: 'evenodd hole',
			svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" fill="currentColor"><path fill-rule="evenodd" d="M0 0H10V10H0Z M2 2H8V8H2Z"/></svg>',
			filledPoint: [1, 1],
			emptyPoint: [5, 5]
		},
		{
			name: 'nonzero nested contours',
			svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" fill="currentColor"><path d="M0 0H10V10H0Z M2 2H8V8H2Z"/></svg>',
			filledPoint: [5, 5]
		}
	];

	for (const sample of cases) {
		const normalizedSvg = normalizeSvg(sample.svg, canvasKit, sample.name);
		const document = new DOMParser().parseFromString(normalizedSvg, 'image/svg+xml');
		const pathData = document.getElementsByTagName('path')[0].getAttribute('d');
		const normalizedPath = canvasKit.Path.MakeFromSVGString(pathData);
		assert.ok(normalizedPath, `${sample.name}: normalized path parses`);
		assert.equal(normalizedPath.getFillType(), canvasKit.FillType.Winding);
		assert.equal(normalizedPath.contains(...sample.filledPoint), true, `${sample.name}: filled region remains filled`);
		if (sample.emptyPoint) {
			assert.equal(normalizedPath.contains(...sample.emptyPoint), false, `${sample.name}: hole remains empty`);
		}
		normalizedPath.delete();
	}
});

test('unions overlapping SVG paths into one font-safe outline', async () => {
	canvasKit ??= await CanvasKitInit();
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" fill="currentColor"><path d="M0 0H6V6H0Z"/><path d="M4 4H10V10H4Z"/></svg>';
	const normalizedSvg = normalizeSvg(svg, canvasKit, 'overlapping-paths');
	const document = new DOMParser().parseFromString(normalizedSvg, 'image/svg+xml');
	const paths = document.getElementsByTagName('path');
	assert.equal(paths.length, 1);
	const normalizedPath = canvasKit.Path.MakeFromSVGString(paths[0].getAttribute('d'));
	assert.ok(normalizedPath);
	assert.equal(normalizedPath.contains(2, 2), true);
	assert.equal(normalizedPath.contains(8, 8), true);
	assert.equal(normalizedPath.contains(5, 5), true);
	normalizedPath.delete();
});

test('normalizes shapes and transformed groups while preserving inherited fill rules', async () => {
	canvasKit ??= await CanvasKitInit();
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor"><g id="group" fill-rule="evenodd" transform="translate(2 1)"><path id="outline" d="M0 0H6V6H0Z M2 2H4V4H2Z"/><circle cx="10" cy="3" r="2"/><rect x="7" y="7" width="5" height="5" rx="1"/></g></svg>';
	const normalizedSvg = normalizeSvg(svg, canvasKit, 'transformed-shapes.svg');
	const document = new DOMParser().parseFromString(normalizedSvg, 'image/svg+xml');
	const normalizedPath = canvasKit.Path.MakeFromSVGString(document.getElementsByTagName('path')[0].getAttribute('d'));
	assert.ok(normalizedPath);
	for (const point of [[3, 2], [12, 4], [11, 10]]) {
		assert.equal(normalizedPath.contains(...point), true, `${point} should be filled`);
	}
	for (const point of [[5, 4], [9.05, 8.05], [0.5, 0.5]]) {
		assert.equal(normalizedPath.contains(...point), false, `${point} should be empty`);
	}
	normalizedPath.delete();
});

test('applies root and nested path transforms', async () => {
	canvasKit ??= await CanvasKitInit();
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" transform="translate(2 1)"><g transform="scale(2)"><path id="shape" transform="translate(1 1)" d="M0 0H2V2H0Z"/></g></svg>';
	const normalizedSvg = normalizeSvg(svg, canvasKit, 'nested-transforms.svg');
	const document = new DOMParser().parseFromString(normalizedSvg, 'image/svg+xml');
	const normalizedPath = canvasKit.Path.MakeFromSVGString(document.getElementsByTagName('path')[0].getAttribute('d'));
	assert.ok(normalizedPath);
	assert.equal(normalizedPath.contains(5, 4), true);
	assert.equal(normalizedPath.contains(1, 1), false);
	normalizedPath.delete();
});

test('applies root transforms in viewport coordinates', async () => {
	canvasKit ??= await CanvasKitInit();
	const cases = [
		{
			svg: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 32 32" transform="translate(4 0)"><path d="M4 4H12V12H4Z"/></svg>',
			bounds: [6, 2, 10, 6]
		},
		{
			svg: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="32" viewBox="4 8 32 16" transform="rotate(180 0 0)"><path d="M8 10H12V14H8Z"/></svg>',
			bounds: [12, 17, 14, 19]
		},
		{
			svg: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" transform="scale(0.5)"><path d="M0 0H4V4H0Z"/></svg>',
			bounds: [4, 4, 6, 6]
		}
	];
	for (const { svg, bounds } of cases) {
		const normalizedSvg = normalizeSvg(svg, canvasKit, 'root-transform.svg');
		const document = new DOMParser().parseFromString(normalizedSvg, 'image/svg+xml');
		const normalizedPath = canvasKit.Path.MakeFromSVGString(document.getElementsByTagName('path')[0].getAttribute('d'));
		assert.ok(normalizedPath);
		const actual = normalizedPath.getBounds();
		for (const [index, expected] of bounds.entries()) {
			assert.ok(Math.abs(actual[index] - expected) < 0.0001, `bounds[${index}] = ${actual[index]}`);
		}
		normalizedPath.delete();
	}
	const unknownViewport = '<svg xmlns="http://www.w3.org/2000/svg" transform="scale(0.5)"><path d="M0 0H4V4H0Z"/></svg>';
	assert.throws(() => normalizeSvg(unknownViewport, canvasKit, 'unknown-viewport.svg'), /expected width or a viewBox/);
	for (const transform of ['not-a-transform', 'translate(garbage)', 'rotate(45, 1)', 'matrix(1 0 0 1 2)']) {
		const invalidTransform = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" transform="${transform}"><path d="M0 0H4V4H0Z"/></svg>`;
		assert.throws(() => normalizeSvg(invalidTransform, canvasKit, 'invalid-transform.svg'), /invalid root transform/);
	}
});

test('accepts valid root transform lists and rejects misplaced commas', async () => {
	canvasKit ??= await CanvasKitInit();
	for (const [transform, point] of [
		['translate(1E1 0)', [11, 1]],
		['translate(1 0) ', [2, 1]],
		['translate(1 0), scale(1)', [2, 1]]
	]) {
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" transform="${transform}"><path d="M0 0H4V4H0Z"/></svg>`;
		const document = new DOMParser().parseFromString(normalizeSvg(svg, canvasKit), 'image/svg+xml');
		const result = canvasKit.Path.MakeFromSVGString(document.getElementsByTagName('path')[0].getAttribute('d'));
		assert.ok(result);
		assert.equal(result.contains(...point), true, transform);
		result.delete();
	}
	for (const transform of [',translate(1 0)', 'translate(1 0),', 'translate(1 0),,scale(1)']) {
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" transform="${transform}"><path d="M0 0H4V4H0Z"/></svg>`;
		assert.throws(() => normalizeSvg(svg, canvasKit), /invalid root transform/, transform);
	}
});

test('preserves the root viewport mapping in the generated font', async () => {
	canvasKit ??= await CanvasKitInit();
	if (process.platform === 'win32') {
		const patch = spawnSync(process.execPath, [path.join(__dirname, 'patch-fantasticon.js')], { encoding: 'utf8' });
		assert.ifError(patch.error);
		assert.equal(patch.status, 0, patch.stderr);
	}
	const { generateFonts } = require('fantasticon');
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codicon-viewport-font-'));
	try {
		const inputDir = path.join(directory, 'icons');
		const outputDir = path.join(directory, 'font');
		fs.mkdirSync(inputDir);
		fs.mkdirSync(outputDir);
		const cases = [
			[
				'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="32" viewBox="0 0 16 16" transform="translate(0 4)"><path d="M2 -10H6V-6H2Z"/></svg>',
				'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="32" viewBox="0 0 16 32"><path d="M2 4H6V6H2Z"/></svg>'
			],
			[
				'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="32" viewBox="4 8 32 16" transform="rotate(180 0 0)"><path d="M8 10H12V14H8Z"/></svg>',
				'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="32" viewBox="0 0 16 32"><path d="M12 17H14V19H12Z"/></svg>'
			]
		];
		const codepoints = {};
		for (const [index, [transformed, reference]] of cases.entries()) {
			for (const [kind, svg] of [['transformed', transformed], ['reference', reference]]) {
				const name = `${kind}-${index}`;
				codepoints[name] = 60000 + index * 2 + (kind === 'reference' ? 1 : 0);
				fs.writeFileSync(path.join(inputDir, `${name}.svg`), normalizeSvg(svg, canvasKit));
			}
		}
		await generateFonts({
			inputDir: inputDir.replace(/\\/g, '/'), outputDir: outputDir.replace(/\\/g, '/'),
			name: 'viewport', fontTypes: ['ttf'], assetTypes: [],
			normalize: true, codepoints
		});
		const font = opentype.loadSync(path.join(outputDir, 'viewport.ttf'));
		for (const [index] of cases.entries()) {
			const actual = font.charToGlyph(String.fromCodePoint(codepoints[`transformed-${index}`])).getBoundingBox();
			const expected = font.charToGlyph(String.fromCodePoint(codepoints[`reference-${index}`])).getBoundingBox();
			assert.ok(expected.x2 > expected.x1 && expected.y2 > expected.y1);
			assert.deepEqual(actual, expected);
		}
	} finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
});

test('clips the root viewport before and after applying a root transform', async () => {
	canvasKit ??= await CanvasKitInit();
	const cases = [
		{
			svg: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" transform="translate(-4 0)"><path d="M14 2H18V6H14Z"/></svg>',
			filled: [11, 3],
			empty: [13, 3]
		},
		{
			svg: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="32" viewBox="0 0 16 16" transform="translate(0 4)"><path d="M2 -10H6V-6H2Z"/></svg>',
			filled: [3, 5],
			empty: [3, 3]
		},
		{
			svg: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" transform="translate(4 0)"><path d="M12 2H16V6H12Z"/></svg>',
			empty: [17, 3]
		}
	];
	for (const { svg, filled, empty } of cases) {
		const normalized = normalizeSvg(svg, canvasKit, 'clipped-root-transform.svg');
		const document = new DOMParser().parseFromString(normalized, 'image/svg+xml');
		const element = document.getElementsByTagName('path')[0];
		if (!element) {
			assert.equal(filled, undefined);
			continue;
		}
		const result = canvasKit.Path.MakeFromSVGString(element.getAttribute('d'));
		assert.ok(result);
		if (filled) {
			assert.equal(result.contains(...filled), true, `${filled} should be filled`);
		}
		assert.equal(result.contains(...empty), false, `${empty} should be empty`);
		result.delete();
	}
});

test('preserves holes when clipping and transforming the root viewport', async () => {
	canvasKit ??= await CanvasKitInit();
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" transform="translate(-2 0)"><path fill-rule="evenodd" d="M0 0H16V16H0Z M4 4H12V12H4Z"/></svg>';
	const normalized = normalizeSvg(svg, canvasKit, 'transformed-hole.svg');
	const document = new DOMParser().parseFromString(normalized, 'image/svg+xml');
	const result = canvasKit.Path.MakeFromSVGString(document.getElementsByTagName('path')[0].getAttribute('d'));
	assert.ok(result);
	assert.equal(result.contains(1, 1), true);
	assert.equal(result.contains(6, 8), false);
	result.delete();
});

test('preserves fractional coordinates and transforms when preparing shapes', async () => {
	canvasKit ??= await CanvasKitInit();
	const shapes = [
		'<path d="M1.25 1.25H5.25V5.25H1.25Z"/>',
		'<circle cx="3.25" cy="3.25" r="2"/>'
	];
	for (const shape of shapes) {
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><g transform="translate(0.5 0.125)">${shape}</g></svg>`;
		const normalizedSvg = normalizeSvg(svg, canvasKit, 'fractional.svg');
		const document = new DOMParser().parseFromString(normalizedSvg, 'image/svg+xml');
		const normalizedPath = canvasKit.Path.MakeFromSVGString(document.getElementsByTagName('path')[0].getAttribute('d'));
		assert.ok(normalizedPath);
		const bounds = normalizedPath.getBounds();
		for (const [index, expected] of [1.75, 1.375, 5.75, 5.375].entries()) {
			assert.ok(Math.abs(bounds[index] - expected) < 0.0001, `bounds[${index}] = ${bounds[index]}`);
		}
		normalizedPath.delete();
	}
});

test('preserves unfilled shapes and inherited fill overrides through SVGO', async () => {
	canvasKit ??= await CanvasKitInit();
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><g fill="None"><path d="M0 0H16V16H0Z"/><rect fill="#f00" x="4" y="4" width="8" height="8"/></g></svg>';
	const prepared = optimize(svg, svgoConfig).data;
	const normalizedSvg = normalizeSvg(prepared, canvasKit, 'unfilled.svg');
	const document = new DOMParser().parseFromString(normalizedSvg, 'image/svg+xml');
	const normalizedPath = canvasKit.Path.MakeFromSVGString(document.getElementsByTagName('path')[0].getAttribute('d'));
	assert.ok(normalizedPath);
	assert.equal(normalizedPath.contains(2, 2), false);
	assert.equal(normalizedPath.contains(8, 8), true);
	normalizedPath.delete();

	const empty = optimize('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none"><path d="M0 0H16V16H0Z"/></svg>', svgoConfig).data;
	const emptyDocument = new DOMParser().parseFromString(normalizeSvg(empty, canvasKit, 'empty-fill.svg'), 'image/svg+xml');
	assert.equal(emptyDocument.getElementsByTagName('path').length, 0);
});

test('handles CSS-wide fill keywords without changing inheritance', async () => {
	canvasKit ??= await CanvasKitInit();
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><g fill="none"><path fill="unset" d="M0 0H16V16H0Z"/><rect fill="initial" x="4" y="4" width="8" height="8"/></g></svg>';
	const normalized = normalizeSvg(optimize(svg, svgoConfig).data, canvasKit, 'css-fill.svg');
	const document = new DOMParser().parseFromString(normalized, 'image/svg+xml');
	const result = canvasKit.Path.MakeFromSVGString(document.getElementsByTagName('path')[0].getAttribute('d'));
	assert.ok(result);
	assert.equal(result.contains(2, 2), false);
	assert.equal(result.contains(8, 8), true);
	result.delete();
	const revert = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="revert" d="M0 0H16V16H0Z"/></svg>';
	assert.throws(() => normalizeSvg(optimize(revert, svgoConfig).data, canvasKit, 'revert.svg'), /unsupported fill/);
});

test('sanitizes source SVGs and preserves root transforms in the sprite', async () => {
	canvasKit ??= await CanvasKitInit();
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codicon-sprite-test-'));
	try {
		for (const dir of ['scripts', 'src/template', 'src/icons', 'dist', 'output']) {
			fs.mkdirSync(path.join(directory, dir), { recursive: true });
		}
		fs.copyFileSync(path.join(__dirname, 'svg-sprite.js'), path.join(directory, 'scripts', 'svg-sprite.js'));
		fs.copyFileSync(path.join(__dirname, 'normalize-winding.js'), path.join(directory, 'scripts', 'normalize-winding.js'));
		fs.copyFileSync(path.join(__dirname, 'embed-svg-data.js'), path.join(directory, 'scripts', 'embed-svg-data.js'));
		fs.copyFileSync(path.join(__dirname, '..', 'svgo.config.js'), path.join(directory, 'svgo.config.js'));
		fs.writeFileSync(path.join(directory, 'src/template/mapping.json'), JSON.stringify({ 60000: ['add'], 60001: ['move'], 60002: ['viewport'] }));
		const source = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" transform="translate(-4 0)"><g fill="none"><path fill="unset" d="M0 0H16V16H0Z"/><path fill="#f00" d="M14 2H18V6H14Z"/></g></svg>';
		fs.writeFileSync(path.join(directory, 'src/icons/add.svg'), source);
		fs.writeFileSync(path.join(directory, 'src/icons/move.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" transform="translate(3 2)"><path d="M1 1H5V5H1Z"/></svg>');
		fs.writeFileSync(path.join(directory, 'src/icons/viewport.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="32" viewBox="0 0 16 16" transform="translate(0 4)"><path d="M2 -10H6V-6H2Z"/></svg>');
		fs.writeFileSync(path.join(directory, 'dist/codicon.html'), 'let svgData = {}; // SVG_DATA_PLACEHOLDER');
		const result = spawnSync(process.execPath, [
			path.join(directory, 'scripts/svg-sprite.js'),
			'--outDir', path.join(directory, 'output'),
			'--outFile', 'sprite.svg'
		], {
			encoding: 'utf8',
			env: { ...process.env, NODE_PATH: path.resolve(__dirname, '..', 'node_modules') }
		});
		assert.ifError(result.error);
		assert.equal(result.status, 0, result.stderr);
		const sprite = fs.readFileSync(path.join(directory, 'output/sprite.svg'), 'utf8');
		assert.doesNotMatch(sprite, /#f00/i);
		assert.match(sprite, /currentColor/);
		const spriteDocument = new DOMParser().parseFromString(sprite, 'image/svg+xml');
		const symbols = Array.from(spriteDocument.getElementsByTagName('symbol'));
		const addSymbol = symbols.find(symbol => symbol.getAttribute('id') === 'add');
		assert.ok(addSymbol);
		const spritePath = canvasKit.Path.MakeFromSVGString(addSymbol.getElementsByTagName('path')[0].getAttribute('d'));
		assert.ok(spritePath);
		assert.equal(spritePath.contains(11, 3), true);
		assert.equal(spritePath.contains(13, 3), false);
		spritePath.delete();
		const moveSymbol = symbols.find(symbol => symbol.getAttribute('id') === 'move');
		assert.ok(moveSymbol);
		const movedPath = canvasKit.Path.MakeFromSVGString(moveSymbol.getElementsByTagName('path')[0].getAttribute('d'));
		assert.ok(movedPath);
		assert.equal(movedPath.contains(5, 4), true);
		assert.equal(movedPath.contains(2, 2), false);
		movedPath.delete();
		const viewportSymbol = symbols.find(symbol => symbol.getAttribute('id') === 'viewport');
		assert.ok(viewportSymbol);
		assert.equal(viewportSymbol.getAttribute('viewBox'), '0 0 16 32');
		const viewportPath = canvasKit.Path.MakeFromSVGString(viewportSymbol.getElementsByTagName('path')[0].getAttribute('d'));
		assert.ok(viewportPath);
		assert.equal(viewportPath.contains(3, 5), true);
		assert.equal(viewportPath.contains(3, 3), false);
		viewportPath.delete();
		const embed = spawnSync(process.execPath, [path.join(directory, 'scripts/embed-svg-data.js')], {
			encoding: 'utf8',
			env: { ...process.env, NODE_PATH: path.resolve(__dirname, '..', 'node_modules') }
		});
		assert.ifError(embed.error);
		assert.equal(embed.status, 0, embed.stderr);
		const html = fs.readFileSync(path.join(directory, 'dist/codicon.html'), 'utf8');
		const match = html.match(/let svgData = (.*?); \/\/ SVG_DATA_PLACEHOLDER/);
		assert.ok(match);
		const embeddedSvg = JSON.parse(match[1]).add;
		assert.match(embeddedSvg, /fill="none"/);
		assert.match(embeddedSvg, /fill="inherit"/);
		assert.match(embeddedSvg, /currentColor/);
		assert.doesNotMatch(embeddedSvg, /#f00/i);
		assert.equal(fs.readFileSync(path.join(directory, 'src/icons/add.svg'), 'utf8'), source);
	} finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
});

test('supports SVGs without a viewBox', async () => {
	canvasKit ??= await CanvasKitInit();
	for (const dimensions of ['width="16" height="16"', '']) {
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" ${dimensions}><circle cx="8" cy="8" r="5"/></svg>`;
		const normalizedSvg = normalizeSvg(svg, canvasKit, 'dimensions.svg');
		const document = new DOMParser().parseFromString(normalizedSvg, 'image/svg+xml');
		const normalizedPath = canvasKit.Path.MakeFromSVGString(document.getElementsByTagName('path')[0].getAttribute('d'));
		assert.ok(normalizedPath);
		assert.equal(normalizedPath.contains(8, 8), true);
		assert.equal(normalizedPath.contains(1, 1), false);
		normalizedPath.delete();
	}
});

test('rejects unsupported SVG effects instead of dropping them', async () => {
	canvasKit ??= await CanvasKitInit();
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><g opacity="0.5"><circle cx="8" cy="8" r="5"/></g></svg>';
	assert.throws(() => normalizeSvg(svg, canvasKit, 'opacity.svg'), /unsupported .* attribute "opacity"/);
	for (const fill of ['transparent', 'rgba(0,0,0,0.5)', 'rgb(0 0 0 / 50%)']) {
		const translucent = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="${fill}" d="M0 0H16V16H0Z"/></svg>`;
		assert.throws(() => normalizeSvg(optimize(translucent, svgoConfig).data, canvasKit, 'translucent.svg'), /unsupported fill/);
	}
});

test('validates large viewBoxes in bounded time', () => {
	const script = `
		const CanvasKitInit = require('canvaskit-wasm/full');
		const { normalizeSvg } = require('./scripts/normalize-winding');
		CanvasKitInit().then(canvasKit => {
			normalizeSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4096 4096"><path d="M0 0H4096V4096H0Z"/></svg>', canvasKit);
		}).catch(error => { console.error(error); process.exitCode = 1; });
	`;
	const result = spawnSync(process.execPath, ['-e', script], {
		cwd: path.resolve(__dirname, '..'),
		timeout: 10000,
		encoding: 'utf8'
	});
	assert.ifError(result.error);
	assert.equal(result.status, 0, result.stderr);
});

test('preserves even-odd counters in symbol-structure', async () => {
	canvasKit ??= await CanvasKitInit();
	const sourcePath = path.resolve(__dirname, '..', 'src', 'icons', 'symbol-structure.svg');
	const normalizedSvg = normalizeSvg(fs.readFileSync(sourcePath, 'utf8'), canvasKit, 'symbol-structure.svg');
	const document = new DOMParser().parseFromString(normalizedSvg, 'image/svg+xml');
	const normalizedPath = canvasKit.Path.MakeFromSVGString(document.getElementsByTagName('path')[0].getAttribute('d'));
	assert.ok(normalizedPath);
	for (const [x, y] of [[3, 2.5], [1.5, 11.5], [10.5, 11.5]]) {
		assert.equal(normalizedPath.contains(x, y), true);
	}
	for (const [x, y] of [[5, 4], [3.5, 11.5], [12.5, 11.5]]) {
		assert.equal(normalizedPath.contains(x, y), false);
	}
	normalizedPath.delete();
});

test('normalizes the issue regression icon and leaves source artwork untouched', async () => {
	canvasKit ??= await CanvasKitInit();
	const sourcePath = path.resolve(__dirname, '..', 'src', 'icons', 'horizontal-rule.svg');
	const sourceSvg = fs.readFileSync(sourcePath, 'utf8');
	const normalizedSvg = normalizeSvg(sourceSvg, canvasKit, 'horizontal-rule.svg');
	assert.notEqual(normalizedSvg, sourceSvg);
	assert.equal(fs.readFileSync(sourcePath, 'utf8'), sourceSvg);

	const document = new DOMParser().parseFromString(normalizedSvg, 'image/svg+xml');
	assert.equal(document.getElementsByTagName('path').length, 1);
});
