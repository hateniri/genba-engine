// gen_edge.cpp: edge-case E57 fixtures for S12 review verification (Foundation API).
// Modes:
//   intcolor <out>            integer colors 0..255, NO colorLimits, 100 pts
//   quat <out> <w> <x> <y> <z>  one scan, pose rotation = given quaternion, 4 axis points
//   mixedint <out>            scan A declared [0,10000] ~9000max; scan B no limits, values 0..1
//   emptyfirst <out>          scan A has color, 0 points; scan B no color, 300 pts
//   rot90 <out>               rotation 90 deg about Z + translation (1,2,3), 6 known points
//   rotaxis <out>             rotation 37 deg about (1,2,3) + translation (5,-2,3), 6 points
//   constint <out>            intensity constant 42.0, no limits, 200 pts
//   mixedcolor <out>          scan A color 300 pts; scan B no color 300 pts
#include <E57Format/E57Format.h>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <string>
#include <vector>

using namespace e57;

static const double PI = 3.14159265358979323846;

struct Pt {
  double x, y, z;
  bool hasColor = false;
  double r = 0, g = 0, b = 0;      // float colors
  int ir = -1, ig = -1, ib = -1;   // integer colors (>=0 means use integer nodes)
  bool hasInt = false;
  double inten = 0;
};

struct ScanSpec {
  std::string name;
  std::vector<Pt> pts;
  double qw = 1, qx = 0, qy = 0, qz = 0, tx = 0, ty = 0, tz = 0;
  bool intColor = false;
  bool protoColor = false; // force color fields into the prototype (empty-scan case)
  bool hasLimits = false;
  double intLo = 0, intHi = 0;
  bool hasColorLimits = false;
  double colLo = 0, colHi = 1;
};

static void writeScan(ImageFile& imf, VectorNode& data3D, const ScanSpec& s, int index) {
  StructureNode scan(imf);
  data3D.append(scan);
  scan.set("name", StringNode(imf, s.name));
  scan.set("guid", StringNode(imf, "{edge-guid-" + std::to_string(index) + "}"));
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
  if (s.hasLimits) {
    StructureNode lim(imf);
    scan.set("intensityLimits", lim);
    lim.set("intensityMinimum", FloatNode(imf, s.intLo));
    lim.set("intensityMaximum", FloatNode(imf, s.intHi));
  }
  bool anyColor = s.protoColor, anyInt = false;
  for (auto& p : s.pts) { anyColor = anyColor || p.hasColor; anyInt = anyInt || p.hasInt; }
  if (anyColor && s.hasColorLimits) {
    StructureNode lim(imf);
    scan.set("colorLimits", lim);
    lim.set("colorRedMinimum", FloatNode(imf, s.colLo));
    lim.set("colorRedMaximum", FloatNode(imf, s.colHi));
    lim.set("colorGreenMinimum", FloatNode(imf, s.colLo));
    lim.set("colorGreenMaximum", FloatNode(imf, s.colHi));
    lim.set("colorBlueMinimum", FloatNode(imf, s.colLo));
    lim.set("colorBlueMaximum", FloatNode(imf, s.colHi));
  }
  StructureNode proto(imf);
  proto.set("cartesianX", FloatNode(imf, 0.0, E57_DOUBLE, -1e9, 1e9));
  proto.set("cartesianY", FloatNode(imf, 0.0, E57_DOUBLE, -1e9, 1e9));
  proto.set("cartesianZ", FloatNode(imf, 0.0, E57_DOUBLE, -1e9, 1e9));
  proto.set("cartesianInvalidState", IntegerNode(imf, 0, 0, 2));
  if (anyInt) proto.set("intensity", FloatNode(imf, 0.0, E57_DOUBLE, -1e9, 1e9));
  if (anyColor) {
    if (s.intColor) {
      proto.set("colorRed", IntegerNode(imf, 0, 0, 255));
      proto.set("colorGreen", IntegerNode(imf, 0, 0, 255));
      proto.set("colorBlue", IntegerNode(imf, 0, 0, 255));
    } else {
      proto.set("colorRed", FloatNode(imf, 0.0, E57_DOUBLE, -10.0, 10.0));
      proto.set("colorGreen", FloatNode(imf, 0.0, E57_DOUBLE, -10.0, 10.0));
      proto.set("colorBlue", FloatNode(imf, 0.0, E57_DOUBLE, -10.0, 10.0));
    }
  }
  size_t n = s.pts.size();
  size_t cap = n ? n : 1; // SourceDestBuffer needs a non-zero capacity even for 0 records
  std::vector<double> X(cap), Y(cap), Z(cap), I(cap), R(cap), G(cap), B(cap);
  std::vector<int64_t> inv(cap, 0), iR(cap), iG(cap), iB(cap);
  for (size_t i = 0; i < n; i++) {
    X[i] = s.pts[i].x; Y[i] = s.pts[i].y; Z[i] = s.pts[i].z;
    I[i] = s.pts[i].inten;
    R[i] = s.pts[i].r; G[i] = s.pts[i].g; B[i] = s.pts[i].b;
    iR[i] = s.pts[i].ir; iG[i] = s.pts[i].ig; iB[i] = s.pts[i].ib;
  }
  std::vector<SourceDestBuffer> bufs;
  bufs.emplace_back(imf, "cartesianX", X.data(), cap, true, true);
  bufs.emplace_back(imf, "cartesianY", Y.data(), cap, true, true);
  bufs.emplace_back(imf, "cartesianZ", Z.data(), cap, true, true);
  bufs.emplace_back(imf, "cartesianInvalidState", inv.data(), cap, true, true);
  if (anyInt) bufs.emplace_back(imf, "intensity", I.data(), cap, true, true);
  if (anyColor) {
    if (s.intColor) {
      bufs.emplace_back(imf, "colorRed", iR.data(), cap, true, true);
      bufs.emplace_back(imf, "colorGreen", iG.data(), cap, true, true);
      bufs.emplace_back(imf, "colorBlue", iB.data(), cap, true, true);
    } else {
      bufs.emplace_back(imf, "colorRed", R.data(), cap, true, true);
      bufs.emplace_back(imf, "colorGreen", G.data(), cap, true, true);
      bufs.emplace_back(imf, "colorBlue", B.data(), cap, true, true);
    }
  }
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
  root.set("guid", StringNode(imf, "{edge-file-guid}"));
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
  try {
    if (mode == "intcolor") {
      ScanSpec s; s.name = "IntColorScan"; s.intColor = true;
      for (int i = 0; i < 100; i++) {
        Pt p; p.x = 10 + i * 0.1; p.y = 20 + (i % 7); p.z = 5 + (i % 3);
        p.hasColor = true; p.ir = i * 255 / 99; p.ig = 255 - p.ir; p.ib = (i * 37) % 256;
        s.pts.push_back(p);
      }
      run(out, {s});
    } else if (mode == "quat") {
      ScanSpec s; s.name = "QuatScan";
      s.qw = atof(argv[3]); s.qx = atof(argv[4]); s.qy = atof(argv[5]); s.qz = atof(argv[6]);
      for (auto v : {std::vector<double>{1, 0, 0}, {0, 1, 0}, {0, 0, 1}, {2, 0, 0}}) {
        Pt p; p.x = v[0]; p.y = v[1]; p.z = v[2]; s.pts.push_back(p);
      }
      run(out, {s});
    } else if (mode == "mixedint") {
      ScanSpec a; a.name = "DeclaredScan"; a.hasLimits = true; a.intLo = 0; a.intHi = 10000;
      for (int i = 0; i < 500; i++) {
        Pt p; p.x = i * 0.05; p.y = 0; p.z = 10; p.hasInt = true; p.inten = 9000.0 * i / 499;
        a.pts.push_back(p);
      }
      ScanSpec b; b.name = "UndeclaredScan";
      for (int i = 0; i < 500; i++) {
        Pt p; p.x = 100 + i * 0.05; p.y = 0; p.z = 10; p.hasInt = true; p.inten = 1.0 * i / 499;
        b.pts.push_back(p);
      }
      run(out, {a, b});
    } else if (mode == "emptyfirst") {
      ScanSpec a; a.name = "EmptyColorScan";
      a.protoColor = true;
      a.pts = {};
      ScanSpec b; b.name = "PlainScan";
      for (int i = 0; i < 300; i++) { Pt p; p.x = i * 0.1; p.y = 1; p.z = 2; b.pts.push_back(p); }
      run(out, {a, b});
    } else if (mode == "rot90") {
      ScanSpec s; s.name = "Rot90Scan";
      double c = std::cos(PI / 4), sn = std::sin(PI / 4);
      s.qw = c; s.qz = sn; s.tx = 1; s.ty = 2; s.tz = 3;
      for (auto v : {std::vector<double>{1, 0, 0}, {0, 1, 0}, {0, 0, 1}, {2, 3, 4}, {-1, 5, 2}, {0.5, -0.25, 10}}) {
        Pt p; p.x = v[0]; p.y = v[1]; p.z = v[2]; s.pts.push_back(p);
      }
      run(out, {s});
    } else if (mode == "rotaxis") {
      ScanSpec s; s.name = "RotAxisScan";
      double ang = 37.0 * PI / 180.0, nrm = std::sqrt(14.0);
      double sh = std::sin(ang / 2);
      s.qw = std::cos(ang / 2); s.qx = sh * 1 / nrm; s.qy = sh * 2 / nrm; s.qz = sh * 3 / nrm;
      s.tx = 5; s.ty = -2; s.tz = 3;
      for (auto v : {std::vector<double>{1, 0, 0}, {0, 1, 0}, {0, 0, 1}, {2, 3, 4}, {-1, 5, 2}, {0.5, -0.25, 10}}) {
        Pt p; p.x = v[0]; p.y = v[1]; p.z = v[2]; s.pts.push_back(p);
      }
      run(out, {s});
    } else if (mode == "constint") {
      ScanSpec s; s.name = "ConstIntensityScan";
      for (int i = 0; i < 200; i++) {
        Pt p; p.x = i * 0.1; p.y = 0; p.z = 0; p.hasInt = true; p.inten = 42.0;
        s.pts.push_back(p);
      }
      run(out, {s});
    } else if (mode == "floatcolor-ok" || mode == "floatcolor-out") {
      ScanSpec s; s.name = "FloatColorScan"; // no colorLimits
      for (int i = 0; i < 100; i++) {
        Pt p; p.x = i * 0.1; p.y = 0; p.z = 0; p.hasColor = true;
        p.r = 0.01 * i; p.g = 0.5; p.b = 1.0 - 0.01 * i;
        if (mode == "floatcolor-out") p.r = 2.0;
        s.pts.push_back(p);
      }
      run(out, {s});
    } else if (mode == "mixedcolor") {
      ScanSpec a; a.name = "ColorScan"; a.hasColorLimits = true; a.colLo = 0; a.colHi = 1;
      for (int i = 0; i < 300; i++) {
        Pt p; p.x = i * 0.1; p.y = 0; p.z = 0; p.hasColor = true;
        p.r = 0.25; p.g = 0.5; p.b = 0.75; a.pts.push_back(p);
      }
      ScanSpec b; b.name = "NoColorScan";
      for (int i = 0; i < 300; i++) { Pt p; p.x = 100 + i * 0.1; p.y = 0; p.z = 0; b.pts.push_back(p); }
      run(out, {a, b});
    } else {
      std::cerr << "unknown mode\n"; return 2;
    }
  } catch (E57Exception& ex) {
    std::cerr << "E57Exception: " << ex.errorStr() << " (" << ex.errorCode() << ")\n";
    return 1;
  }
  return 0;
}
