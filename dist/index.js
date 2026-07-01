import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import * as React from 'react';
import CrazyGLWrapper, { useContent, useHeroAnimationFrame, useHeroReady, } from '@crazygl/core';
import metadata from './metadata.json';
import './style.css';
/* ─────────────────────────────────────────────────────────────────────────
   Shader Playground

   A live procedural shader composition as the full-bleed hero background,
   with the headline + CTA layered cleanly on top. The shader is the kind
   of thing you'd see on a flagship creative-coding tool landing page
   (Spline, Rive, Unity, Three Studio).

   Technique
     - Single fullscreen triangle, WebGL2, GLSL ES 3.00.
     - Multi-step integer-hash gradient noise (no fract(sin), no time term
       inside the hash) — see skill catalog.
     - Multi-octave Fractal Brownian Motion (3..8 octaves).
     - Iñigo Quilez domain warping: q = fbm(p + warp*fbm(p + warp*fbm(p))).
       Two levels of warp give the painterly, "field flowing through
       itself" character.
     - View-angle iridescent fresnel: synth a normal from the field's
       gradient (via finite differences), compute a faux fresnel term, and
       mix the curated palette with a thin-film-like cos(thickness*angle)
       hue shift. This is what produces the oil-slick / aurora shimmer.
     - Pointer subtly biases the warp direction and the iridescence focal
       point so dragging the cursor reads as "stirring" the field.
     - Filmic grain + vignette + brightness/contrast at the end.

   References
     - Iñigo Quilez, "Domain warping" — iquilezles.org/articles/warp/
     - Iñigo Quilez, "Smooth Voronoi / value noise / FBM primers"
     - Thin-film interference colour shift — Pixel and Poly tutorials
     - Skill catalog: GLSL anti-patterns (multi-step hash, no fract(sin),
       no time-in-dot, no reserved words).

   Coordinate spaces
     fragCoord   — pixel coords, [0..res.x] x [0..res.y]
     fragUV      — aspect-corrected centred, [-aspect/2..aspect/2] x [-0.5..0.5]
     u_input     — wrapper pointer / interaction, 0..1, top-left origin.
                   Y is FLIPPED vs fragUV.y (fragUV.y > 0 = top of screen).
   ───────────────────────────────────────────────────────────────────────── */
const VERT = `#version 300 es
in vec2 a_position;
void main() { gl_Position = vec4(a_position, 0.0, 1.0); }`;
const FRAG = `#version 300 es
precision highp float;
out vec4 outColor;

// Coordinate spaces:
//   fragCoord  pixel coords [0..res.x] x [0..res.y]
//   fragUV     aspect-corrected centred [-aspect/2..aspect/2] x [-0.5..0.5]
//   u_input    runtime input 0..1, top-left origin. Y FLIPPED vs fragUV.

uniform vec2  u_resolution;
uniform float u_time;
uniform vec2  u_input;
uniform float u_inputActive;
uniform float u_flowSpeed;
uniform float u_warp;
uniform float u_pointerInfluence;
uniform int   u_octaves;
uniform float u_brightness;
uniform float u_contrast;
uniform float u_grain;
uniform float u_vignette;

// Eight palette anchor colours (4 stops per palette, 2 palettes per row of
// the constant arrays for brevity). Picked at runtime by u_paletteId.
uniform int  u_paletteId;

// ── Hash + value noise ──────────────────────────────────────────────────
// Multi-step non-linear hash. Two fract steps + a non-linear coupling.
// Skill catalog: replaces fract(sin*BIG) which has visible diagonal moire.
float hash21(vec2 p) {
	p = fract(p * vec2(123.34, 456.21));
	p += dot(p, p + 45.32);
	return fract(p.x * p.y);
}

// Quintic interpolant — smoother than smoothstep cubic, kills the
// grid-aligned bands you sometimes see in FBM.
float vnoise(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
	float a = hash21(i + vec2(0.0, 0.0));
	float b = hash21(i + vec2(1.0, 0.0));
	float c = hash21(i + vec2(0.0, 1.0));
	float d = hash21(i + vec2(1.0, 1.0));
	return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Multi-octave FBM. Octaves variable from a uniform so the slider really
// changes detail. Lacunarity 2.07 (not 2.0) breaks axis-aligned tiling.
float fbm(vec2 p) {
	float v = 0.0;
	float amp = 0.5;
	float freq = 1.0;
	// Up to 8 octaves; loop bound is a compile-time constant for GLSL ES,
	// then we gate by u_octaves at runtime.
	for (int i = 0; i < 8; i++) {
		if (i >= u_octaves) break;
		v += amp * vnoise(p * freq);
		freq *= 2.07;
		amp *= 0.5;
	}
	return v;
}

// ── Iridescent palette ──────────────────────────────────────────────────
// Each palette has 4 stops blended over t in [0,1]. We hard-code the
// stops in switch-style if-blocks so the GLSL compiler keeps them in
// registers — no array indexing into a constant table needed.
vec3 palette(float t) {
	t = clamp(t, 0.0, 1.0);
	vec3 a, b, c, d;
	if (u_paletteId == 0) {
		// Iridescent (oil-slick neon)
		a = vec3(0.05, 0.02, 0.18);
		b = vec3(0.55, 0.10, 0.85);
		c = vec3(0.10, 0.85, 0.95);
		d = vec3(1.00, 0.78, 0.40);
	} else if (u_paletteId == 1) {
		// Aurora — cyan / magenta / lime
		a = vec3(0.02, 0.04, 0.14);
		b = vec3(0.10, 0.85, 0.70);
		c = vec3(0.55, 0.35, 0.95);
		d = vec3(0.85, 1.00, 0.55);
	} else if (u_paletteId == 2) {
		// Sunset
		a = vec3(0.10, 0.04, 0.20);
		b = vec3(0.92, 0.32, 0.45);
		c = vec3(1.00, 0.62, 0.40);
		d = vec3(1.00, 0.92, 0.70);
	} else if (u_paletteId == 3) {
		// Lava
		a = vec3(0.02, 0.01, 0.02);
		b = vec3(0.55, 0.05, 0.05);
		c = vec3(1.00, 0.35, 0.05);
		d = vec3(1.00, 0.88, 0.55);
	} else if (u_paletteId == 4) {
		// Oil slick — deep teal / fuchsia
		a = vec3(0.02, 0.06, 0.10);
		b = vec3(0.05, 0.45, 0.55);
		c = vec3(0.85, 0.20, 0.65);
		d = vec3(0.55, 0.85, 1.00);
	} else if (u_paletteId == 5) {
		// Ice — cyan / white / cobalt
		a = vec3(0.04, 0.07, 0.18);
		b = vec3(0.22, 0.55, 0.95);
		c = vec3(0.75, 0.95, 1.00);
		d = vec3(1.00, 1.00, 1.00);
	} else if (u_paletteId == 6) {
		// Mono — graphite gradient
		a = vec3(0.04, 0.04, 0.05);
		b = vec3(0.22, 0.22, 0.24);
		c = vec3(0.55, 0.55, 0.58);
		d = vec3(0.92, 0.92, 0.94);
	} else {
		// Galaxy — indigo / pink / gold
		a = vec3(0.04, 0.02, 0.16);
		b = vec3(0.30, 0.10, 0.55);
		c = vec3(0.90, 0.30, 0.65);
		d = vec3(1.00, 0.80, 0.45);
	}
	// Two-stage mix: ab over t in [0, 0.5], cd over t in [0.5, 1.0],
	// then crossfade the two pairs.
	float s = smoothstep(0.0, 0.5, t);
	float s2 = smoothstep(0.5, 1.0, t);
	vec3 left  = mix(a, b, s);
	vec3 right = mix(c, d, s2);
	return mix(left, right, smoothstep(0.35, 0.85, t));
}

void main() {
	vec2 res = u_resolution;
	vec2 fragUV = (gl_FragCoord.xy - 0.5 * res) / min(res.x, res.y);

	// Pointer in fragUV space. u_input is 0..1 top-left; convert to centred
	// aspect-corrected space and FLIP Y so pointer-up = fragUV.y up.
	vec2 ptr01 = u_input;
	float inAct = step(0.5, u_inputActive);
	vec2 ptrUV = vec2(
		(ptr01.x - 0.5) * (res.x / min(res.x, res.y)),
		(0.5 - ptr01.y)
	) * inAct;

	// Time. Scaled by flow speed externally — when the user freezes via
	// reduced-motion the JS side passes a constant time and u_flowSpeed = 0.
	float t = u_time;

	// ── Domain-warped FBM (Iñigo Quilez) ────────────────────────────────
	// p:  base position in the noise field. Drift slowly over time.
	// q:  first-level warp — fbm-evaluated at offset positions, sampled
	//     in 2 independent channels so the warp vector is 2D.
	// r:  second-level warp — fbm-evaluated at base + warp*q.
	// The pointer adds a small directional bias to the second warp so
	// dragging visibly stirs the field around the cursor.
	vec2 p = fragUV * 2.6 + vec2(t * 0.05, t * 0.04);

	// First-level warp vector.
	vec2 q = vec2(
		fbm(p + vec2(0.00, 0.00)),
		fbm(p + vec2(5.20, 1.30))
	);

	// Pointer pull — vector FROM fragment TO pointer, scaled by influence.
	// We don't normalise (so the pull is stronger near the cursor); we do
	// clamp the magnitude to avoid blowing up at the cursor centre.
	vec2 pull = ptrUV - fragUV;
	// Guard against /0 at the cursor centre. length(p + 1e-4) per catalog.
	float pullLen = length(pull) + 1e-4;
	vec2 pullDir = pull / pullLen;
	float pullFalloff = exp(-pullLen * 1.8);            // soft halo, ~0.5 fragUV radius
	vec2 pointerBias = pullDir * pullFalloff * u_pointerInfluence * 0.9;

	// Second-level warp vector.
	vec2 r = vec2(
		fbm(p + u_warp * q + vec2(1.70, 9.20) + vec2(t * 0.12, 0.0) + pointerBias),
		fbm(p + u_warp * q + vec2(8.30, 2.80) + vec2(0.0, t * 0.13) - pointerBias)
	);

	// Final scalar field.
	float f = fbm(p + u_warp * r);

	// ── Field gradient → faux normal → iridescent fresnel ───────────────
	// Finite differences in fragUV space. eps in fragUV units.
	float eps = 0.0025;
	float fx = fbm(p + vec2(eps, 0.0) * 2.6 + u_warp * r) - f;
	float fy = fbm(p + vec2(0.0, eps) * 2.6 + u_warp * r) - f;
	// Faux normal: tilt a flat (0,0,1) by the gradient. The 6.0 scale tunes
	// how "embossed" the field reads. View dir is fixed (0,0,1) since this
	// is a flat shader; fresnel becomes purely a function of normal.z.
	vec3 nrm = normalize(vec3(-fx, -fy, 1.0 / 6.0));
	float NdotV = clamp(nrm.z, 0.0, 1.0);
	// Schlick-style fresnel — bright at grazing (low NdotV), dim head-on.
	float fres = pow(1.0 - NdotV, 3.0);

	// Iridescent hue shift: a thin-film-style cos term that rotates the
	// palette index with the fresnel band. Without it the palette would be
	// a flat mapping of f → colour; with it, ridges shimmer through the
	// palette as the field flows.
	float thickness = 4.5;
	float iri = 0.5 + 0.5 * cos(thickness * fres * 6.2831 + t * 0.6 + f * 4.0);

	// Final palette parameter. Blend the field value f (the "altitude" of
	// the field) with the iridescent term, weighted by fresnel so flat
	// areas stay close to the field's natural colour and rim areas shimmer.
	float palT = mix(f, iri, 0.55 * fres + 0.15);

	vec3 col = palette(palT);

	// Specular highlight along the fresnel band — a hot rim sheen that
	// reads as "wet" / "metallic". Tinted by a brighter sample of the
	// palette so it doesn't go pure white.
	vec3 sheenTint = palette(clamp(palT + 0.25, 0.0, 1.0));
	col += sheenTint * pow(fres, 2.5) * 0.45;

	// ── Final look ──────────────────────────────────────────────────────
	// Brightness + contrast around 0.5 midpoint.
	col *= u_brightness;
	col = (col - 0.5) * u_contrast + 0.5;

	// Vignette — anchors the eye to the centre + heading.
	float r2 = length(fragUV);
	col *= 1.0 - smoothstep(0.55, 1.15, r2) * u_vignette;

	// Filmic grain. Multi-step hash from skill catalog — NOT fract(sin).
	// Two octaves at different frequencies, XOR-like combined to break up
	// any residual tile/stripe regularity. Per-frame seed is added to the
	// UV BEFORE the hash (not inside the dot product) so each frame is an
	// independent random field, killing static patterns.
	//
	// We use a normalised UV (gl_FragCoord / resolution.y) rather than raw
	// pixel coords so the hash inputs stay small — large pixel coords
	// (e.g. 1920 * 443.0 ~ 850k) chew through float32 mantissa and produce
	// visible stripes on HD displays.
	vec2 ng = gl_FragCoord.xy / res.y;
	float frameSeed1 = fract(u_time * 71.41) + 0.137;
	float frameSeed2 = fract(u_time * 113.79) + 0.521;

	// Octave A — fine grain.
	vec2 ga = fract((ng + vec2(frameSeed1, frameSeed2)) * vec2(443.8975, 397.2973));
	ga += dot(ga, ga + 19.19);
	float g1 = fract(ga.x * ga.y);

	// Octave B — slightly coarser, offset frame seed and rotated freqs to
	// decorrelate from octave A.
	vec2 gb = fract((ng * 1.7 + vec2(frameSeed2 * 1.31, frameSeed1 * 0.83)) * vec2(285.7321, 561.4413));
	gb += dot(gb, gb + 27.73);
	float g2 = fract(gb.x * gb.y);

	// XOR-like combine via abs(diff) — destroys any shared structure that
	// survived in either octave alone. Re-centre around 0.
	float g = abs(g1 - g2) + 0.5 * (g1 + g2) - 0.75;
	col += vec3(g) * u_grain;

	outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;
// ── Palette id mapping (JS side) ───────────────────────────────────────
const PALETTE_IDS = {
    iridescent: 0,
    aurora: 1,
    sunset: 2,
    lava: 3,
    oil: 4,
    ice: 5,
    mono: 6,
    galaxy: 7,
};
// Per-palette "luminance hint" — used by the auto text-colour mode to pick
// black vs white. Lower number = palette is generally dark → use white.
const PALETTE_LUMINANCE = {
    iridescent: 0.32,
    aurora: 0.38,
    sunset: 0.55,
    lava: 0.30,
    oil: 0.30,
    ice: 0.72,
    mono: 0.40,
    galaxy: 0.36,
};
function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const err = gl.getShaderInfoLog(s);
        // Surface compile errors — blank canvas debugging.
        // eslint-disable-next-line no-console
        console.error('[shader-playground] compile failed:', err);
        gl.deleteShader(s);
        throw new Error(err || 'compile failed');
    }
    return s;
}
function ShaderPlaygroundInner(props) {
    const { size, input, reducedMotion, palette = 'iridescent', flowSpeed = 0.35, fbmOctaves = 6, warpStrength = 0.85, pointerInfluence = 0.45, brightness = 1.0, contrast = 1.05, grain = 0.05, vignette = 0.35, textColorMode = 'auto', textColor = '#ffffff', ctaLabel = 'Open the playground', ctaBgColor = '#ffffff', ctaTextColor = '#0b0c10', onCTAClick = '', } = props;
    useHeroReady(props);
    const content = useContent(props);
    const canvasRef = React.useRef(null);
    const glRef = React.useRef(null);
    const programRef = React.useRef(null);
    const uRef = React.useRef({});
    // Smoothed time / pointer — refs so we don't allocate per frame.
    const tRef = React.useRef(0);
    const ptrRef = React.useRef({ x: 0.5, y: 0.5, active: 0 });
    // One-shot GL init.
    React.useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas)
            return;
        const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, premultipliedAlpha: false });
        if (!gl) {
            // eslint-disable-next-line no-console
            console.warn('[shader-playground] WebGL2 not available.');
            return;
        }
        glRef.current = gl;
        try {
            const program = gl.createProgram();
            gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT));
            gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG));
            gl.linkProgram(program);
            if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
                // eslint-disable-next-line no-console
                console.error('[shader-playground] link failed:', gl.getProgramInfoLog(program));
                return;
            }
            programRef.current = program;
            // Single fullscreen triangle — cheaper than a quad (no diagonal seam).
            const buf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
            const loc = gl.getAttribLocation(program, 'a_position');
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
            for (const name of [
                'u_resolution', 'u_time', 'u_input', 'u_inputActive',
                'u_flowSpeed', 'u_warp', 'u_pointerInfluence', 'u_octaves',
                'u_brightness', 'u_contrast', 'u_grain', 'u_vignette',
                'u_paletteId',
            ]) {
                uRef.current[name] = gl.getUniformLocation(program, name);
            }
            gl.useProgram(program);
        }
        catch (e) {
            // eslint-disable-next-line no-console
            console.error('[shader-playground] init failed:', e);
        }
    }, []);
    // Resize. Cap DPR at 1.5x — the field is fill-rate bound and the look
    // holds beautifully at 1x.
    React.useEffect(() => {
        const canvas = canvasRef.current;
        const gl = glRef.current;
        if (!canvas || !gl)
            return;
        const dpr = Math.min(size.dpr ?? 1, 1.5);
        const w = Math.max(1, Math.floor(size.width * dpr));
        const h = Math.max(1, Math.floor(size.height * dpr));
        if (canvas.width !== w)
            canvas.width = w;
        if (canvas.height !== h)
            canvas.height = h;
        gl.viewport(0, 0, w, h);
    }, [size.width, size.height, size.dpr]);
    const paletteId = PALETTE_IDS[palette] ?? 0;
    useHeroAnimationFrame(props.rootRef, ({ delta }) => {
        const gl = glRef.current;
        const program = programRef.current;
        const canvas = canvasRef.current;
        if (!gl || !program || !canvas)
            return;
        // Time integration: reduced motion freezes on a deliberately
        // beautiful frame (t = a small offset so the captured field has
        // visible structure rather than a flat noise zero).
        const effSpeed = reducedMotion ? 0 : flowSpeed;
        tRef.current += (delta || 0.016) * effSpeed;
        const tNow = reducedMotion ? 11.3 : tRef.current;
        // Smooth the pointer — raw input snaps and would make the warp
        // jerk. One-pole low-pass per frame, ~12Hz cut at 60fps.
        const ptr = ptrRef.current;
        const targetX = input?.x ?? 0.5;
        const targetY = input?.y ?? 0.5;
        const active = input?.active ? 1 : 0;
        const k = 0.12;
        ptr.x += (targetX - ptr.x) * k;
        ptr.y += (targetY - ptr.y) * k;
        ptr.active = active;
        const u = uRef.current;
        gl.uniform2f(u.u_resolution, canvas.width, canvas.height);
        gl.uniform1f(u.u_time, tNow);
        gl.uniform2f(u.u_input, ptr.x, ptr.y);
        gl.uniform1f(u.u_inputActive, ptr.active);
        gl.uniform1f(u.u_flowSpeed, effSpeed);
        gl.uniform1f(u.u_warp, warpStrength);
        gl.uniform1f(u.u_pointerInfluence, pointerInfluence);
        gl.uniform1i(u.u_octaves, Math.max(3, Math.min(8, Math.round(fbmOctaves))));
        gl.uniform1f(u.u_brightness, brightness);
        gl.uniform1f(u.u_contrast, contrast);
        gl.uniform1f(u.u_grain, grain);
        gl.uniform1f(u.u_vignette, vignette);
        gl.uniform1i(u.u_paletteId, paletteId);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
    // ── Overlay text colour ───────────────────────────────────────────────
    // Auto mode picks black vs white from the palette's luminance hint.
    // Custom mode honours the user's pick.
    const autoColor = (PALETTE_LUMINANCE[palette] ?? 0.4) > 0.6
        ? '#0b0c10'
        : '#ffffff';
    const overlayColor = textColorMode === 'white'
        ? '#ffffff'
        : textColorMode === 'black'
            ? '#0b0c10'
            : textColorMode === 'custom'
                ? textColor
                : autoColor;
    // Slight contrast wash behind the heading for legibility in busy frames.
    const isDark = overlayColor.toLowerCase() === '#ffffff' || overlayColor.toLowerCase() === '#fff';
    const headingShadow = isDark
        ? '0 6px 60px rgba(0,0,0,0.5), 0 1px 0 rgba(0,0,0,0.25)'
        : '0 6px 60px rgba(255,255,255,0.35), 0 1px 0 rgba(255,255,255,0.2)';
    const showDefaultCta = props.contentType !== 'custom' && props.contentType !== 'two-columns';
    const handleCTAClick = (e) => {
        if (typeof onCTAClick === 'function') {
            e.preventDefault();
            onCTAClick(e);
            return;
        }
        if (typeof onCTAClick === 'string' && onCTAClick.length > 0) {
            e.preventDefault();
            window.location.href = onCTAClick;
            return;
        }
        // undefined / empty → no-op
    };
    return (_jsxs(_Fragment, { children: [_jsx("crazygl-stage", { children: _jsx("canvas", { ref: canvasRef, className: "crazygl-shader-playground-canvas", "aria-hidden": "true" }) }), _jsx("crazygl-content", { children: _jsxs("div", { className: "crazygl-shader-playground-content", style: { color: overlayColor, ['--cgl-shader-heading-shadow']: headingShadow }, children: [content.node, showDefaultCta ? (_jsx("div", { className: "crazygl-shader-playground-cta-row", children: _jsx("button", { type: "button", onClick: handleCTAClick, className: "crazygl-shader-playground-cta", style: {
                                    color: ctaTextColor,
                                    background: ctaBgColor,
                                }, children: ctaLabel }) })) : null] }) })] }));
}
export default function ShaderPlaygroundHero(props) {
    return _jsx(CrazyGLWrapper, { hero: ShaderPlaygroundInner, metadata: metadata, ...props });
}
export { metadata };
