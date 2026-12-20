const fs = require('fs');
const path = require('path');
const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const CanvasKitInit = require('canvaskit-wasm/full');
const { reorient } = require('svg-reorient');
const { optimize } = require('svgo');

const MAX_FILL_DIFFERENCE = 0.0025;
const SAMPLES_PER_AXIS = 64;
const SVG_NUMBER = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?';

function validateTransform(transform, filename) {
	const transformPattern = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^()]*)\)/gy;
	const numberPattern = new RegExp(SVG_NUMBER, 'g');
	let offset = 0;
	let count = 0;

	while (offset < transform.length) {
		while (/\s/.test(transform[offset] ?? '')) {
			offset++;
		}
		if (offset === transform.length) {
			break;
		}
		if (transform[offset] === ',') {
			if (count === 0) {
				throw new Error(`${filename}: invalid root transform "${transform}".`);
			}
			offset++;
			while (/\s/.test(transform[offset] ?? '')) {
				offset++;
			}
		}
		transformPattern.lastIndex = offset;
		const match = transformPattern.exec(transform);
		if (!match) {
			throw new Error(`${filename}: invalid root transform "${transform}".`);
		}

		const values = [];
		let valueOffset = 0;
		for (const valueMatch of match[2].matchAll(numberPattern)) {
			const separator = match[2].slice(valueOffset, valueMatch.index);
			if (values.length === 0 ? !/^\s*$/.test(separator) : !/^(?:\s*,\s*|\s+)$/.test(separator)) {
				throw new Error(`${filename}: invalid root transform "${transform}".`);
			}
			const value = Number(valueMatch[0]);
			if (!Number.isFinite(value)) {
				throw new Error(`${filename}: invalid root transform "${transform}".`);
			}
			values.push(value);
			valueOffset = valueMatch.index + valueMatch[0].length;
		}
		if (!/^\s*$/.test(match[2].slice(valueOffset)) || !validTransformArguments(match[1], values.length)) {
			throw new Error(`${filename}: invalid root transform "${transform}".`);
		}

		count++;
		offset = transformPattern.lastIndex;
	}

	if (count === 0 && transform.trim()) {
		throw new Error(`${filename}: invalid root transform "${transform}".`);
	}
}

function validTransformArguments(name, count) {
	switch (name) {
		case 'matrix':
			return count === 6;
		case 'translate':
		case 'scale':
			return count === 1 || count === 2;
		case 'rotate':
			return count === 1 || count === 3;
		case 'skewX':
		case 'skewY':
			return count === 1;
	}
}

const convertRoundedRects = {
	name: 'convertRoundedRects',
	fn: () => ({
		element: {
			enter(node) {
				if (node.name !== 'rect' || (node.attributes.rx == null && node.attributes.ry == null)) {
					return;
				}
				const number = value => value != null && /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(value) ? Number(value) : NaN;
				const x = number(node.attributes.x ?? '0');
				const y = number(node.attributes.y ?? '0');
				const width = number(node.attributes.width);
				const height = number(node.attributes.height);
				const rx = Math.min(number(node.attributes.rx ?? node.attributes.ry), width / 2);
				const ry = Math.min(number(node.attributes.ry ?? node.attributes.rx), height / 2);
				if (![x, y, width, height, rx, ry].every(Number.isFinite) || width <= 0 || height <= 0 || rx < 0 || ry < 0) {
					return;
				}
				node.name = 'path';
				node.attributes.d = rx === 0 || ry === 0
					? `M${x} ${y}h${width}v${height}h${-width}Z`
					: `M${x + rx} ${y}H${x + width - rx}A${rx} ${ry} 0 0 1 ${x + width} ${y + ry}V${y + height - ry}A${rx} ${ry} 0 0 1 ${x + width - rx} ${y + height}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + height - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`;
				for (const attribute of ['x', 'y', 'width', 'height', 'rx', 'ry']) {
					delete node.attributes[attribute];
				}
			}
		}
	})
};

function rootTransformInUserSpace(root, filename) {
	const transform = root.getAttribute('transform');
	validateTransform(transform, filename);
	if (root.hasAttribute('preserveAspectRatio')) {
		throw new Error(`${filename}: unsupported SVG attribute "preserveAspectRatio".`);
	}
	const viewBox = root.hasAttribute('viewBox')
		? root.getAttribute('viewBox').trim().split(/[ ,]+/).map(Number)
		: null;
	if (viewBox && (viewBox.length !== 4 || viewBox.some(value => !Number.isFinite(value)) || viewBox[2] <= 0 || viewBox[3] <= 0)) {
		throw new Error(`${filename}: expected a valid viewBox for the root transform.`);
	}
	function viewportLength(name, fallback) {
		if (!root.hasAttribute(name)) {
			if (fallback == null) {
				throw new Error(`${filename}: expected ${name} or a viewBox for the root transform.`);
			}
			return fallback;
		}
		const value = root.getAttribute(name).trim();
		const length = parseFloat(value);
		if (!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(?:px)?$/i.test(value) || !Number.isFinite(length) || length <= 0) {
			throw new Error(`${filename}: expected a positive ${name} in pixels for the root transform.`);
		}
		return length;
	}
	const width = viewportLength('width', viewBox?.[2]);
	const height = viewportLength('height', viewBox?.[3]);
	const [left, top, boxWidth, boxHeight] = viewBox ?? [0, 0, width, height];
	const scale = Math.min(width / boxWidth, height / boxHeight);
	if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(1 / scale)) {
		throw new Error(`${filename}: invalid viewport scale for the root transform.`);
	}
	const offsetX = (width - boxWidth * scale) / 2;
	const offsetY = (height - boxHeight * scale) / 2;

	// Root transforms use viewport coordinates and a default origin at its center.
	return {
		transform: `translate(${left} ${top}) scale(${1 / scale}) translate(${-offsetX} ${-offsetY}) translate(${width / 2} ${height / 2}) ${transform} translate(${-width / 2} ${-height / 2}) translate(${offsetX} ${offsetY}) scale(${scale}) translate(${-left} ${-top})`,
		viewport: [left - offsetX / scale, top - offsetY / scale, width / scale, height / scale],
		viewportTransform: `translate(${offsetX} ${offsetY}) scale(${scale}) translate(${-left} ${-top})`,
		width,
		height
	};
}

function parseSvg(svg, filename, prepare = true) {
	const parser = new DOMParser({
		onError(level, message) {
			if (level !== 'warning') {
				throw new Error(`${filename}: ${message}`);
			}
		}
	});
	const document = parser.parseFromString(svg, 'image/svg+xml');
	const root = document.documentElement;

	if (!root || root.localName !== 'svg') {
		throw new Error(`${filename}: expected an SVG root element.`);
	}

	if (prepare) {
		const elements = Array.from(root.getElementsByTagName('*'));
		if (root.hasAttribute('transform') || elements.some(element => element.localName !== 'path' || element.hasAttribute('transform'))) {
			let rootTransform;
			if (root.hasAttribute('transform')) {
				rootTransform = rootTransformInUserSpace(root, filename);
				root.removeAttribute('transform');
			}
			const prepared = optimize(new XMLSerializer().serializeToString(document), {
				plugins: [
					{ name: 'removeAttrs', params: { attrs: 'id' } },
					convertRoundedRects,
					{ name: 'convertShapeToPath', params: { convertArcs: true, floatPrecision: 8 } },
					'moveGroupAttrsToElems',
					{ name: 'convertPathData', params: { floatPrecision: 8, transformPrecision: 8 } },
					'collapseGroups'
				]
			}).data;
			return { ...parseSvg(prepared, filename, false), rootTransform };
		}
	}

	for (const attribute of Array.from(root.attributes)) {
		if (!['xmlns', 'id', 'width', 'height', 'viewBox', 'fill', 'fill-rule', 'clip-rule'].includes(attribute.name)) {
			throw new Error(`${filename}: unsupported SVG attribute "${attribute.name}".`);
		}
	}

	const paths = [];
	function collectPaths(parent) {
		for (const child of Array.from(parent.childNodes)) {
			if (child.nodeType !== 1) {
				continue;
			}
			if (!['g', 'path'].includes(child.localName)) {
				throw new Error(`${filename}: unsupported SVG element <${child.nodeName}>.`);
			}
			for (const attribute of Array.from(child.attributes)) {
				const allowed = child.localName === 'path' ? ['id', 'd', 'fill', 'fill-rule', 'clip-rule'] : ['id', 'fill', 'fill-rule', 'clip-rule'];
				if (!allowed.includes(attribute.name)) {
					throw new Error(`${filename}: unsupported ${child.localName} attribute "${attribute.name}".`);
				}
			}
			if (child.localName === 'g') {
				collectPaths(child);
			} else {
				paths.push(child);
			}
		}
	}
	collectPaths(root);

	return { document, root, paths };
}

function pathIsFilled(pathElement, root, filename) {
	let element = pathElement;
	while (element && element.nodeType === 1) {
		const fill = element.getAttribute('fill');
		if (fill && fill !== 'inherit') {
			if (fill === 'none') {
				return false;
			}
			if (fill === 'currentColor') {
				return true;
			}
			throw new Error(`${filename}: unsupported fill "${fill}".`);
		}
		element = element === root ? null : element.parentNode;
	}
	return true;
}

function fillTypeForPath(pathElement, root, canvasKit, filename) {
	let element = pathElement;
	let rule;
	while (element && element.nodeType === 1) {
		const value = element.getAttribute('fill-rule');
		if (value && value !== 'inherit') {
			rule = value;
			break;
		}
		element = element === root ? null : element.parentNode;
	}
	rule ||= 'nonzero';
	if (rule === 'evenodd') {
		return canvasKit.FillType.EvenOdd;
	}
	if (rule === 'nonzero') {
		return canvasKit.FillType.Winding;
	}
	throw new Error(`${filename}: unsupported fill-rule "${rule}".`);
}

function assertEquivalentFill(expectedPath, normalizedPath, root, filename, viewport) {
	let viewBox = viewport;
	if (!viewBox && root.hasAttribute('viewBox')) {
		viewBox = root.getAttribute('viewBox').trim().split(/[ ,]+/).map(Number);
	} else if (!viewBox) {
		const expectedBounds = expectedPath.getBounds();
		const normalizedBounds = normalizedPath.getBounds();
		const left = Math.min(expectedBounds[0], normalizedBounds[0]);
		const top = Math.min(expectedBounds[1], normalizedBounds[1]);
		const right = Math.max(expectedBounds[2], normalizedBounds[2]);
		const bottom = Math.max(expectedBounds[3], normalizedBounds[3]);
		viewBox = [
			root.hasAttribute('width') ? 0 : left,
			root.hasAttribute('height') ? 0 : top,
			root.hasAttribute('width') ? parseFloat(root.getAttribute('width')) : right - left,
			root.hasAttribute('height') ? parseFloat(root.getAttribute('height')) : bottom - top
		];
	}
	if (viewBox.length !== 4 || viewBox.some(value => !Number.isFinite(value)) || viewBox[2] <= 0 || viewBox[3] <= 0) {
		throw new Error(`${filename}: expected a valid viewBox or dimensions for fill validation.`);
	}

	const [left, top, width, height] = viewBox;
	let samples = 0;
	let differences = 0;
	for (let row = 0; row < SAMPLES_PER_AXIS; row++) {
		const y = top + (row + 0.5) * height / SAMPLES_PER_AXIS;
		for (let column = 0; column < SAMPLES_PER_AXIS; column++) {
			const x = left + (column + 0.5) * width / SAMPLES_PER_AXIS;
			samples++;
			if (expectedPath.contains(x, y) !== normalizedPath.contains(x, y)) {
				differences++;
			}
		}
	}

	if (differences / samples > MAX_FILL_DIFFERENCE) {
		throw new Error(`${filename}: winding normalization changed the filled area (${differences}/${samples} samples differ).`);
	}
}

function clipToViewport(sourcePath, viewport, canvasKit, filename) {
	const [left, top, width, height] = viewport;
	const rect = canvasKit.Path.MakeFromSVGString(`M${left} ${top}h${width}v${height}h${-width}Z`);
	if (!rect) {
		throw new Error(`${filename}: could not construct the viewport clip.`);
	}
	try {
		const clipped = canvasKit.Path.MakeFromOp(sourcePath, rect, canvasKit.PathOp.Intersect);
		if (!clipped) {
			throw new Error(`${filename}: could not clip the root viewport.`);
		}
		return clipped;
	} finally {
		rect.delete();
	}
}

function transformPath(sourcePath, transform, canvasKit, filename) {
	const document = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg"><g><path/></g></svg>', 'image/svg+xml');
	document.getElementsByTagName('g')[0].setAttribute('transform', transform);
	document.getElementsByTagName('path')[0].setAttribute('d', sourcePath.toSVGString());
	const transformed = optimize(new XMLSerializer().serializeToString(document), {
		plugins: [
			'moveGroupAttrsToElems',
			{ name: 'convertPathData', params: { floatPrecision: 8, transformPrecision: 8 } },
			'collapseGroups'
		]
	}).data;
	const transformedDocument = new DOMParser().parseFromString(transformed, 'image/svg+xml');
	const element = transformedDocument.getElementsByTagName('path')[0];
	if (!element || element.hasAttribute('transform')) {
		throw new Error(`${filename}: could not flatten the root transform.`);
	}
	const result = canvasKit.Path.MakeFromSVGString(element.getAttribute('d'));
	if (!result) {
		throw new Error(`${filename}: could not parse the transformed path.`);
	}
	result.setFillType(sourcePath.getFillType());
	return result;
}

function normalizePathElements(paths, root, canvasKit, filename, rootTransform) {
	let combinedPath;

	try {
		for (const pathElement of paths) {
			const pathData = pathElement.getAttribute('d');
			if (!pathData) {
				throw new Error(`${filename}: path element is missing its d attribute.`);
			}

			const sourcePath = canvasKit.Path.MakeFromSVGString(pathData);
			if (!sourcePath) {
				throw new Error(`${filename}: could not parse an SVG path.`);
			}

			try {
				sourcePath.setFillType(fillTypeForPath(pathElement, root, canvasKit, filename));
				const union = combinedPath
					? canvasKit.Path.MakeFromOp(combinedPath, sourcePath, canvasKit.PathOp.Union)
					: sourcePath.copy();
				if (!union) {
					throw new Error(`${filename}: could not combine SVG paths.`);
				}
				combinedPath?.delete();
				combinedPath = union;
			} finally {
				sourcePath.delete();
			}
		}

		if (!combinedPath || combinedPath.countPoints() === 0) {
			throw new Error(`${filename}: normalization produced an empty glyph.`);
		}

		if (rootTransform) {
			const clipped = clipToViewport(combinedPath, rootTransform.viewport, canvasKit, filename);
			combinedPath.delete();
			combinedPath = clipped;
			if (combinedPath.countPoints() === 0) {
				return null;
			}
			const transformed = transformPath(combinedPath, rootTransform.transform, canvasKit, filename);
			combinedPath.delete();
			combinedPath = transformed;
			const finalClip = clipToViewport(combinedPath, rootTransform.viewport, canvasKit, filename);
			combinedPath.delete();
			combinedPath = finalClip;
			if (combinedPath.countPoints() === 0) {
				return null;
			}
		}

		const evenOddPath = canvasKit.Path.MakeFromOp(combinedPath, combinedPath, canvasKit.PathOp.Union);
		if (!evenOddPath) {
			throw new Error(`${filename}: could not simplify the combined path.`);
		}

		try {
			const evenOddSvg = `<svg><path fill-rule="evenodd" d="${evenOddPath.toSVGString()}"/></svg>`;
			const reorientedDocument = new DOMParser().parseFromString(reorient(evenOddSvg), 'image/svg+xml');
			const reorientedPaths = reorientedDocument.getElementsByTagName('path');
			if (reorientedPaths.length !== 1) {
				throw new Error(`${filename}: winding conversion did not produce one path.`);
			}

			const windingPath = canvasKit.Path.MakeFromSVGString(reorientedPaths[0].getAttribute('d'));
			if (!windingPath) {
				throw new Error(`${filename}: could not parse the winding-normalized path.`);
			}
			try {
				windingPath.setFillType(canvasKit.FillType.Winding);
				assertEquivalentFill(combinedPath, windingPath, root, filename, rootTransform?.viewport);
				if (!rootTransform) {
					return windingPath.toSVGString();
				}
				const viewportPath = transformPath(windingPath, rootTransform.viewportTransform, canvasKit, filename);
				try {
					return viewportPath.toSVGString();
				} finally {
					viewportPath.delete();
				}
			} finally {
				windingPath.delete();
			}
		} finally {
			evenOddPath.delete();
		}
	} finally {
		combinedPath?.delete();
	}
}

function normalizeSvg(svg, canvasKit, filename = '<svg>') {
	const { document, root, paths, rootTransform } = parseSvg(svg, filename);
	if (paths.length === 0) {
		return new XMLSerializer().serializeToString(document);
	}

	const filledPaths = paths.filter(pathElement => pathIsFilled(pathElement, root, filename));
	const pathData = filledPaths.length ? normalizePathElements(filledPaths, root, canvasKit, filename, rootTransform) : null;
	for (const child of Array.from(root.childNodes)) {
		if (child.nodeType === 1) {
			root.removeChild(child);
		}
	}

	if (pathData) {
		const normalizedPath = document.createElementNS(root.namespaceURI, 'path');
		normalizedPath.setAttribute('d', pathData);
		root.appendChild(normalizedPath);
	}
	if (rootTransform) {
		// The font converter scales the viewBox axes independently, unlike SVG's default meet.
		root.setAttribute('width', rootTransform.width);
		root.setAttribute('height', rootTransform.height);
		root.setAttribute('viewBox', `0 0 ${rootTransform.width} ${rootTransform.height}`);
	}
	root.setAttribute('fill', 'currentColor');
	root.setAttribute('fill-rule', 'nonzero');

	return new XMLSerializer().serializeToString(document);
}

async function normalizeDirectory(directory) {
	const canvasKit = await CanvasKitInit();
	const findSvgFiles = currentDirectory => fs.readdirSync(currentDirectory, { withFileTypes: true })
		.flatMap(entry => {
			const entryPath = path.join(currentDirectory, entry.name);
			if (entry.isDirectory()) {
				return findSvgFiles(entryPath);
			}
			return entry.isFile() && entry.name.endsWith('.svg') ? [entryPath] : [];
		});
	const filePaths = findSvgFiles(directory).sort();
	if (filePaths.length === 0) {
		throw new Error(`No SVG icons found in ${directory}.`);
	}

	for (const filePath of filePaths) {
		const filename = path.relative(directory, filePath);
		const svg = fs.readFileSync(filePath, 'utf8');
		const normalized = normalizeSvg(svg, canvasKit, filename);
		fs.writeFileSync(filePath, normalized, 'utf8');
	}
	console.log(`Normalized winding for ${filePaths.length} SVG icons.`);
}

if (require.main === module) {
	const directory = path.resolve(__dirname, '..', 'dist', 'icons');
	normalizeDirectory(directory).catch(error => {
		console.error(error);
		process.exitCode = 1;
	});
}

module.exports = { normalizeSvg };
