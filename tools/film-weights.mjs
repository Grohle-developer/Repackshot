// M7: the spectral weights of the thin-film model (engine/crates/rt-core/src/bsdf/film.rs, src/core/thin-film.ts and
// the WGSL of src/render/gpu/wgsl.ts). A film's reflectance is evaluated at 12 wavelengths, 400 to 730 nm every 30 nm;
// the weights below turn the 12 values into linear sRGB. They are
//
//   w_c(l) = (M xyz(l))_c * B(l, 6504 K)   normalised so that the 12 weights of a channel add up to 1,
//
// with xyz the multi-lobe Gaussian fit of the CIE 1931 colour matching functions of Wyman, Sloan and Shirley, "Simple
// Analytic Approximations to the CIE XYZ Color Matching Functions", JCGT 2(2), 2013; B the Planck spectrum of a 6504 K
// black body (the usual stand-in for the D65 white of sRGB); M the XYZ to linear sRGB matrix of IEC 61966-2-1.
// The normalisation makes a spectrum that is constant (c at every wavelength) come out as exactly (c, c, c).
//
//   node tools/film-weights.mjs
const g = (l, mu, s1, s2) => {
  const t = (l - mu) / (l < mu ? s1 : s2);
  return Math.exp(-0.5 * t * t);
};
const xyz = (l) => [
  1.056 * g(l, 599.8, 37.9, 31.0) + 0.362 * g(l, 442.0, 16.0, 26.7) - 0.065 * g(l, 501.1, 20.4, 26.2),
  0.821 * g(l, 568.8, 46.9, 40.5) + 0.286 * g(l, 530.9, 16.3, 31.1),
  1.217 * g(l, 437.0, 11.8, 36.0) + 0.681 * g(l, 459.0, 26.0, 13.8),
];
const M = [
  [3.2406, -1.5372, -0.4986],
  [-0.9689, 1.8758, 0.0415],
  [0.0557, -0.204, 1.057],
];
const planck = (l, T) => {
  const x = l * 1e-9;
  return 1 / (x ** 5 * (Math.exp(1.4388e-2 / (x * T)) - 1));
};
const lambdas = Array.from({ length: 12 }, (_, i) => 400 + 30 * i);
const raw = lambdas.map((l) => {
  const c = xyz(l);
  const b = planck(l, 6504);
  return M.map((row) => (row[0] * c[0] + row[1] * c[1] + row[2] * c[2]) * b);
});
const sums = [0, 1, 2].map((c) => raw.reduce((s, r) => s + r[c], 0));
const w = raw.map((r) => r.map((v, c) => v / sums[c]));
console.log('// wavelengths', lambdas.join(', '));
for (const r of w) console.log(`[${r.map((v) => v.toFixed(7)).join(', ')}],`);
