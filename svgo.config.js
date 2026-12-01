module.exports = {
    plugins: [

        {
            name: 'normalizeFills',
            fn: () => ({
                element: {
                    enter(node) {
                        const fill = node.attributes.fill;
                        if (!fill) {
                            return;
                        }
                        const value = fill.trim();
                        const keyword = value.toLowerCase();
                        if (keyword === 'none' || keyword === 'inherit' || keyword === 'unset') {
                            node.attributes.fill = keyword === 'unset' ? 'inherit' : keyword;
                        } else if (keyword === 'currentcolor' || keyword === 'initial') {
                            node.attributes.fill = 'currentColor';
                        } else if (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value) ||
                            (/^[a-z]+$/i.test(value) && !['transparent', 'revert'].includes(keyword)) ||
                            /^rgb\(\s*[-+.\d%]+(?:\s*,\s*|\s+)[-+.\d%]+(?:\s*,\s*|\s+)[-+.\d%]+\s*\)$/i.test(value)) {
                            node.attributes.fill = 'currentColor';
                        }
                    }
                }
            })
        },
        {
            name: 'addAttributesToSVGElement',
            params: {
                attributes: [
                    {
                        fill: 'currentColor'
                    }
                ]
            }
        }
    ]
}