// The cheapest way through a recording (n frames) for a score (m frames), k bands each, unit length rows. Free start within `lead`, free end.
#include <stdlib.h>
#include <string.h>
float walk(const float *s, int m, const float *r, int n, int k, int lead, int *path) {
  float *c = malloc(sizeof(float) * n), *d = malloc(sizeof(float) * n), *e = malloc(sizeof(float) * n); unsigned char *b = calloc((size_t)m * n, 1);
  for (int i = 0; i < m; i++) {
    const float *a = s + (size_t)i * k;
    for (int j = 0; j < n; j++) {
      if (abs((int)((long)j * m / n) - i) > m / 2 + 400) { c[j] = 1; continue; }
      float x = 0; const float *q = r + (size_t)j * k; for (int t = 0; t < k; t++) x += a[t] * q[t]; c[j] = 1 - x; }
    if (!i) for (int j = 0; j < n; j++) d[j] = j < lead ? c[j] : 1e9f;
    else for (int j = 0; j < n; j++) {
      float best = d[j] + .04f, v; unsigned char w = 4;
      if (j > 0) { v = e[j - 1]; if (v < best) { best = v; w = 1; } }
      if (j > 1) { v = e[j - 2] + .5f * c[j - 1] + .02f; if (v < best) { best = v; w = 2; } }
      if (j > 2) { v = e[j - 3] + .5f * (c[j - 1] + c[j - 2]) + .06f; if (v < best) { best = v; w = 3; } }
      d[j] = best + c[j]; b[(size_t)i * n + j] = w; }
    memcpy(e, d, sizeof(float) * n); }
  int j = 0; for (int q = 0; q < n; q++) if (d[q] < d[j]) j = q;
  float cost = d[j] / m; for (int i = m - 1; i >= 0; i--) { path[i] = j; unsigned char w = b[(size_t)i * n + j]; if (w > 0 && w < 4) j -= w; }
  free(c); free(d); free(e); free(b); return cost;
}
