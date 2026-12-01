const SVGSpriter = require("svg-sprite");
const path = require("path");
const fs = require("fs");
const { optimize } = require("svgo");
const { DOMParser } = require("@xmldom/xmldom");
const CanvasKitInit = require("canvaskit-wasm/full");
const svgoConfig = require("../svgo.config");
const { normalizeSvg } = require("./normalize-winding");
const opts = require("minimist")(process.argv.slice(2));
const config = {
  mode: {
    symbol: {
      dest: opts.outDir,
      sprite: opts.outFile,
    },
  },
};
const spriter = new SVGSpriter(config);
const mapping = require("../src/template/mapping.json");

// New format: mapping is { "code": ["alias1", "alias2", ...] }
// Build a lookup from alias to code for easy access
const aliasToCode = {};
Object.entries(mapping).forEach(([code, aliases]) => {
  aliases.forEach(alias => {
    aliasToCode[alias] = parseInt(code);
  });
});

// Check if the icons directory exists and has SVG files
const iconsDir = path.resolve(__dirname, '..', 'src', 'icons');

if (!fs.existsSync(iconsDir)) {
  console.error(`Error: Icons directory not found at ${iconsDir}`);
  // List parent directory contents for debugging
  try {
    const parentDir = path.resolve(iconsDir, '..');
    if (fs.existsSync(parentDir)) {
      console.log(`Contents of ${parentDir}:`);
      console.log(fs.readdirSync(parentDir));
    }
  } catch (err) {
    console.error(`Error reading parent directory: ${err.message}`);
  }
  process.exit(1);
}

const svgFiles = fs.readdirSync(iconsDir).filter(file => file.endsWith('.svg'));
if (svgFiles.length === 0) {
  console.error(`Error: No SVGs found in ${iconsDir}`);
  console.error('Make sure all SVG files are properly committed and available in the build.');
  process.exit(1);
}

console.log(`Found ${svgFiles.length} SVG files in ${iconsDir}`);

// Find all aliases that share the same code as the given alias
const findNames = (aliasName) => {
  const code = aliasToCode[aliasName];
  if (!code) return [aliasName];
  
  // Find all aliases with this code
  const codeStr = code.toString();
  return mapping[codeStr] || [aliasName];
};

async function buildSprite() {
  let processedFiles = 0;
  let canvasKit;

  // Process all unique aliases (we use a Set to track processed icons)
  const processedIcons = new Set();

  for (const [code, aliases] of Object.entries(mapping)) {
    // The SVG file backing this icon may be named after any of its aliases,
    // not necessarily the primary one, so pick whichever file actually exists.
    const sourceAlias = aliases.find(alias =>
      fs.existsSync(path.resolve(iconsDir, `${alias}.svg`))
    );

    if (!sourceAlias) {
      console.error(`Error: no SVG file found for code ${code} (aliases: ${aliases.join(", ")})`);
      process.exit(1);
    }

    // Skip if we've already processed this icon
    if (processedIcons.has(sourceAlias)) {
      continue;
    }

    // Use path.resolve for cross-platform compatibility
    const file = path.resolve(iconsDir, `${sourceAlias}.svg`);
    let svg = optimize(fs.readFileSync(file, "utf-8"), { ...svgoConfig, path: file }).data;
    const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
    if (root.hasAttribute("transform")) {
      canvasKit ??= await CanvasKitInit();
      svg = normalizeSvg(svg, canvasKit, file);
    }

    processedFiles++;
    processedIcons.add(sourceAlias);

    // Add sprite entries for all aliases of this icon
    for (const name of aliases) {
      // Use path.resolve for cross-platform compatibility
      const svgPath = path.resolve(iconsDir, `${name}.svg`);
      spriter.add(
        svgPath,
        name + ".svg",
        svg,
      );
    }
  }

  console.log(`Processed ${processedFiles} SVG files from mapping`);

  if (processedFiles === 0) {
    console.error('Error: No SVG files were processed from the mapping');
    process.exit(1);
  }

  spriter.compile(function (error, result, data) {
    if (error) {
      console.error('Error compiling sprites:', error);
      process.exit(1);
    }

    if (!result.symbol || !result.symbol.sprite) {
      console.error('Error: No sprite was generated');
      process.exit(1);
    }

    try {
      // Use path.resolve for cross-platform compatibility
      const outDirPath = path.resolve(opts.outDir);
      fs.mkdirSync(outDirPath, { recursive: true });
      fs.writeFileSync(result.symbol.sprite.path, result.symbol.sprite.contents);
    } catch (err) {
      console.error('Error writing output file:', err);
      process.exit(1);
    }
  });
}

buildSprite().catch(error => {
  console.error('Error preparing sprites:', error);
  process.exitCode = 1;
});
