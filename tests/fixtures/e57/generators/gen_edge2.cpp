// gen_edge2.cpp: second batch of edge-case E57 fixtures for S12 re-review fixes.
// Modes:
//   badcolorlimits <out> <zero|partial>  integer colors 0..255 + unusable colorLimits
//   constcolor <out>                     IntegerNode(128,128,128) colors, no colorLimits
//   nantrans <out>                       2 scans; scan B translation.x = NaN
//   nonfinite <out>                      Inf coord point, NaN color point, NaN intensity point
//   sphinvalid <out>                     spherical scan, sphericalInvalidState on 10 of 100
//   returnclamp <out>                    returnIndex 0..9, returnCount 12 (LAS clamps to 7)
//   badlimits <out>                      intensityLimits [5000, 100] (hi < lo)
//   partiallimits <out>                  intensityLimits with only intensityMinimum
//   colorinvalidmix <out>                float colors; 1 color-invalid point with red=255
//   colorinvalidmix <out> fallback     omit colorLimits and flag another point as coordinate-invalid
//   intinvonly <out>                     isIntensityInvalid field but NO intensity field
#include <E57Format/E57Format.h>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <limits>
#include <string>
#include <vector>

using namespace e57;

struct Pt {
  double x = 0, y = 0, z = 0;                 // cartesian, or spherical (range, az, el)
  bool hasColor = false;
  double r = 0, g = 0, b = 0;
  int ir = -1, ig = -1, ib = -1;
  bool hasInt = false;
  double inten = 0;
  int64_t cartInv = 0, sphInv = 0, colInv = 0, intInv = 0;
  int64_t rIdx = 0, rCnt = 0;
};

struct ScanSpec {
  std::string name;
  std::vector<Pt> pts;
  bool spherical = false;
  double qw = 1, qx = 0, qy = 0, qz = 0, tx = 0, ty = 0, tz = 0;
  bool intColor = false;
  bool protoColor = false, protoIntInvOnly = false;
  bool hasReturns = false;
  // colorLimits: none | full | zero | partial(min only)
  std::string colorLimits = "none";
  double colLo = 0, colHi = 1;
  // intensityLimits: none | full | invalid(hi<lo) | partial(min only)
  std::string intLimits = "none";
  double intLo = 0, intHi = 0;
};

static void writeScan(ImageFile& imf, VectorNode& data3D, const ScanSpec& s, int index) {
  StructureNode scan(imf);
  data3D.append(scan);
  scan.set("name", StringNode(imf, s.name));
  scan.set("guid", StringNode(imf, "{edge2-guid-" + std::to_string(index) + "}"));
  StructureNode pose(imf);
  scan.set("pose", pose);
  StructureNode rot(imf);
  pose.set("rotation", rot);
  rot.set("w", FloatNode(imf, s.qw));
  rot.set("x", FloatNode(imf, s.qx));
  rot.set("y", FloatNode(imf, s.qy));
  rot.set("z", FloatNode(imf, s.qz));
  StructureNode tr(imf);
  pose.set("translation", tr);
  tr.set("x", FloatNode(imf, s.tx));
  tr.set("y", FloatNode(imf, s.ty));
  tr.set("z", FloatNode(imf, s.tz));
  if (s.intLimits != "none") {
    StructureNode lim(imf);
    scan.set("intensityLimits", lim);
    lim.set("intensityMinimum", FloatNode(imf, s.intLo));
    if (s.intLimits != "partial") lim.set("intensityMaximum", FloatNode(imf, s.intHi));
  }
  bool anyColor = s.protoColor, anyInt = false, anyColInv = false, anyIntInv = false;
  for (auto& p : s.pts) {
    anyColor = anyColor || p.hasColor;
    anyInt = anyInt || p.hasInt;
    anyColInv = anyColInv || p.colInv != 0;
    anyIntInv = anyIntInv || p.intInv != 0;
  }
  if (s.protoIntInvOnly) anyIntInv = true;
  if (anyColor && s.colorLimits != "none") {
    StructureNode lim(imf);
    scan.set("colorLimits", lim);
    double lo = s.colorLimits == "zero" ? 0.0 : s.colLo;
    double hi = s.colorLimits == "zero" ? 0.0 : s.colHi;
    lim.set("colorRedMinimum", FloatNode(imf, lo));
    lim.set("colorGreenMinimum", FloatNode(imf, lo));
    lim.set("colorBlueMinimum", FloatNode(imf, lo));
    if (s.colorLimits != "partial") {
      lim.set("colorRedMaximum", FloatNode(imf, hi));
      lim.set("colorGreenMaximum", FloatNode(imf, hi));
      lim.set("colorBlueMaximum", FloatNode(imf, hi));
    }
  }
  const double big = 1e9;
  StructureNode proto(imf);
  if (s.spherical) {
    proto.set("sphericalRange", FloatNode(imf, 0.0, E57_DOUBLE, 0.0, big));
    proto.set("sphericalAzimuth", FloatNode(imf, 0.0, E57_DOUBLE, -4.0, 4.0));
    proto.set("sphericalElevation", FloatNode(imf, 0.0, E57_DOUBLE, -2.0, 2.0));
    proto.set("sphericalInvalidState", IntegerNode(imf, 0, 0, 2));
  } else {
    proto.set("cartesianX", FloatNode(imf, 0.0, E57_DOUBLE, -big, big));
    proto.set("cartesianY", FloatNode(imf, 0.0, E57_DOUBLE, -big, big));
    proto.set("cartesianZ", FloatNode(imf, 0.0, E57_DOUBLE, -big, big));
    proto.set("cartesianInvalidState", IntegerNode(imf, 0, 0, 2));
  }
  if (anyInt) proto.set("intensity", FloatNode(imf, 0.0, E57_DOUBLE, -big, big));
  if (anyIntInv) proto.set("isIntensityInvalid", IntegerNode(imf, 0, 0, 2));
  if (anyColor) {
    if (s.intColor) {
      int v = s.name == "ConstColorScan" ? 128 : 0;
      int hi = s.name == "ConstColorScan" ? 128 : 255;
      proto.set("colorRed", IntegerNode(imf, v, v, hi));
      proto.set("colorGreen", IntegerNode(imf, v, v, hi));
      proto.set("colorBlue", IntegerNode(imf, v, v, hi));
    } else {
      proto.set("colorRed", FloatNode(imf, 0.0, E57_DOUBLE, -1e9, 1e9));
      proto.set("colorGreen", FloatNode(imf, 0.0, E57_DOUBLE, -1e9, 1e9));
      proto.set("colorBlue", FloatNode(imf, 0.0, E57_DOUBLE, -1e9, 1e9));
    }
  }
  if (anyColInv) proto.set("isColorInvalid", IntegerNode(imf, 0, 0, 2));
  if (s.hasReturns) {
    proto.set("returnIndex", IntegerNode(imf, 0, 0, 127));
    proto.set("returnCount", IntegerNode(imf, 0, 0, 127));
  }
  size_t n = s.pts.size(), cap = n ? n : 1;
  std::vector<double> X(cap), Y(cap), Z(cap), I(cap), R(cap), G(cap), B(cap);
  std::vector<int64_t> inv(cap, 0), ci(cap, 0), ii(cap, 0), iR(cap), iG(cap), iB(cap), ri(cap), rc(cap);
  for (size_t i = 0; i < n; i++) {
    X[i] = s.pts[i].x; Y[i] = s.pts[i].y; Z[i] = s.pts[i].z;
    I[i] = s.pts[i].inten;
    R[i] = s.pts[i].r; G[i] = s.pts[i].g; B[i] = s.pts[i].b;
    iR[i] = s.pts[i].ir; iG[i] = s.pts[i].ig; iB[i] = s.pts[i].ib;
    inv[i] = s.spherical ? s.pts[i].sphInv : s.pts[i].cartInv;
    ci[i] = s.pts[i].colInv; ii[i] = s.pts[i].intInv;
    ri[i] = s.pts[i].rIdx; rc[i] = s.pts[i].rCnt;
  }
  std::vector<SourceDestBuffer> bufs;
  auto addD = [&](const char* f, std::vector<double>& v) { bufs.emplace_back(imf, f, v.data(), cap, true, true); };
  auto addI = [&](const char* f, std::vector<int64_t>& v) { bufs.emplace_back(imf, f, v.data(), cap, true, true); };
  if (s.spherical) {
    addD("sphericalRange", X); addD("sphericalAzimuth", Y); addD("sphericalElevation", Z);
    addI("sphericalInvalidState", inv);
  } else {
    addD("cartesianX", X); addD("cartesianY", Y); addD("cartesianZ", Z);
    addI("cartesianInvalidState", inv);
  }
  if (anyInt) addD("intensity", I);
  if (anyIntInv) addI("isIntensityInvalid", ii);
  if (anyColor) {
    if (s.intColor) { addI("colorRed", iR); addI("colorGreen", iG); addI("colorBlue", iB); }
    else { addD("colorRed", R); addD("colorGreen", G); addD("colorBlue", B); }
  }
  if (anyColInv) addI("isColorInvalid", ci);
  if (s.hasReturns) { addI("returnIndex", ri); addI("returnCount", rc); }
  VectorNode codecs(imf, true);
  CompressedVectorNode points(imf, proto, codecs);
  scan.set("points", points);
  CompressedVectorWriter writer = points.writer(bufs);
  if (n) writer.write((unsigned)n);
  writer.close();
}

static void run(const char* out, const std::vector<ScanSpec>& scans) {
  ImageFile imf(out, "w");
  StructureNode root = imf.root();
  root.set("formatName", StringNode(imf, "ASTM E57 3D Imaging Data File"));
  root.set("guid", StringNode(imf, "{edge2-file-guid}"));
  root.set("versionMajor", IntegerNode(imf, 1));
  root.set("versionMinor", IntegerNode(imf, 0));
  VectorNode data3D(imf, true);
  root.set("data3D", data3D);
  VectorNode images(imf, true);
  root.set("images2D", images);
  root.set("coordinateMetadata", StringNode(imf, ""));
  for (size_t i = 0; i < scans.size(); i++) writeScan(imf, data3D, scans[i], (int)i);
  imf.close();
  std::cout << "wrote " << out << "\n";
}

int main(int argc, char** argv) {
  if (argc < 3) { std::cerr << "usage\n"; return 2; }
  std::string mode = argv[1];
  const char* out = argv[2];
  const double nan = std::numeric_limits<double>::quiet_NaN();
  const double inf = std::numeric_limits<double>::infinity();
  try {
    if (mode == "badcolorlimits") {
      ScanSpec s; s.name = "IntColorBadLimitsScan"; s.intColor = true;
      if (argc != 4) return 2;
      s.colorLimits = argv[3]; // zero | partial
      for (int i = 0; i < 100; i++) {
        Pt p; p.x = 10 + i * 0.1; p.y = 20 + (i % 7); p.z = 5 + (i % 3);
        p.hasColor = true; p.ir = i * 255 / 99; p.ig = 255 - p.ir; p.ib = (i * 37) % 256;
        s.pts.push_back(p);
      }
      run(out, {s});
    } else if (mode == "constcolor") {
      ScanSpec s; s.name = "ConstColorScan"; s.intColor = true;
      for (int i = 0; i < 50; i++) {
        Pt p; p.x = i * 0.1; p.y = 0; p.z = 0;
        p.hasColor = true; p.ir = 128; p.ig = 128; p.ib = 128;
        s.pts.push_back(p);
      }
      run(out, {s});
    } else if (mode == "nantrans") {
      ScanSpec a; a.name = "GoodScan";
      for (int i = 0; i < 100; i++) { Pt p; p.x = i * 0.1; p.y = 0; p.z = 0; a.pts.push_back(p); }
      ScanSpec b; b.name = "NanTransScan"; b.tx = nan;
      for (int i = 0; i < 100; i++) { Pt p; p.x = i * 0.1; p.y = 5; p.z = 0; b.pts.push_back(p); }
      run(out, {a, b});
    } else if (mode == "nonfinite") {
      ScanSpec s; s.name = "NonfiniteScan"; s.colorLimits = "full"; s.colLo = 0; s.colHi = 1;
      s.intLimits = "full"; s.intLo = 0; s.intHi = 1000;
      for (int i = 0; i < 50; i++) {
        Pt p; p.x = i * 0.1; p.y = 0; p.z = 0;
        p.hasColor = true; p.r = 0.5; p.g = 0.25; p.b = 0.75;
        p.hasInt = true; p.inten = 500;
        s.pts.push_back(p);
      }
      s.pts[10].x = inf;                 // non-finite coordinate
      s.pts[20].r = nan;                 // non-finite color
      s.pts[30].inten = nan;             // non-finite intensity
      run(out, {s});
    } else if (mode == "sphinvalid") {
      ScanSpec s; s.name = "SphericalScan"; s.spherical = true;
      for (int i = 0; i < 100; i++) {
        Pt p; p.x = 10.0; p.y = 0.01 * i; p.z = 0.05; // range, azimuth, elevation
        if (i < 10) p.sphInv = 1;
        s.pts.push_back(p);
      }
      run(out, {s});
    } else if (mode == "returnclamp") {
      ScanSpec s; s.name = "ReturnClampScan"; s.hasReturns = true;
      for (int i = 0; i < 20; i++) {
        Pt p; p.x = i * 0.1; p.y = 0; p.z = 0; p.rIdx = i % 10; p.rCnt = 12;
        s.pts.push_back(p);
      }
      run(out, {s});
    } else if (mode == "badlimits") {
      ScanSpec s; s.name = "BadLimitsScan"; s.intLimits = "invalid"; s.intLo = 5000; s.intHi = 100;
      for (int i = 0; i < 100; i++) {
        Pt p; p.x = i * 0.1; p.y = 0; p.z = 0; p.hasInt = true; p.inten = 1000 + i;
        s.pts.push_back(p);
      }
      run(out, {s});
    } else if (mode == "partiallimits") {
      ScanSpec s; s.name = "PartialLimitsScan"; s.intLimits = "partial"; s.intLo = 0;
      for (int i = 0; i < 100; i++) {
        Pt p; p.x = i * 0.1; p.y = 0; p.z = 0; p.hasInt = true; p.inten = 400.0 * i / 99;
        s.pts.push_back(p);
      }
      run(out, {s});
    } else if (mode == "colorinvalidmix") {
      ScanSpec s; s.name = "ColorInvalidMixScan"; s.colorLimits = "full"; s.colLo = 0; s.colHi = 1;
      for (int i = 0; i < 100; i++) {
        Pt p; p.x = i * 0.1; p.y = 0; p.z = 0;
        p.hasColor = true; p.r = 0.5; p.g = 0.25; p.b = 0.75;
        s.pts.push_back(p);
      }
      s.pts[42].colInv = 1; s.pts[42].r = 255.0; // invalid point with out-of-range garbage
      if (argc == 4 && std::string(argv[3]) == "fallback") {
        s.colorLimits = "none";
        s.pts[23].cartInv = 1; s.pts[23].r = 255.0;
      }
      run(out, {s});
    } else if (mode == "intinvonly") {
      ScanSpec s; s.name = "IntInvOnlyScan"; s.protoIntInvOnly = true;
      for (int i = 0; i < 100; i++) {
        Pt p; p.x = i * 0.1; p.y = 0; p.z = 0; p.intInv = i % 2;
        s.pts.push_back(p);
      }
      run(out, {s});
    } else {
      std::cerr << "unknown mode\n"; return 2;
    }
  } catch (E57Exception& ex) {
    std::cerr << "E57Exception: " << ex.errorStr() << " (" << ex.errorCode() << ")\n";
    return 1;
  }
  return 0;
}
