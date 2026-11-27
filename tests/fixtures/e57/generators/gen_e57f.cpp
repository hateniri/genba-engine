// Spike fixture generator for E57 using the libE57Format Foundation API.
// Writes FARO-style files: cartesian coordinates as Float(double), colors as
// Float in [0,1] with colorLimits 0..1, intensity as Float(double).
// Modes:
//   write <out.e57> <limits lo,hi|none> <scan> [<scan>...]
//     scan = name|binpath|tx,ty,tz|flags   flags: any of c i r t
//     bin = float64 records of 11: x y z r g b intensity retIdx retCnt timeStamp index
//   spherical <out.e57> <bin>   (bin slots 0..2 = range, azimuth, elevation)
//   invalid <out.e57>           (100 pts with invalid-state flags)
//   empty <out.e57>             (one scan with 0 points)
//   large <out.e57> <count>     (streamed synthetic points)
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <functional>
#include <iostream>
#include <string>
#include <vector>

#include <E57Format/E57Format.h>

namespace {

std::vector<double> readBin(const std::string &path, int64_t &count) {
  std::ifstream in(path, std::ios::binary | std::ios::ate);
  if (!in) { std::cerr << "cannot open " << path << "\n"; exit(2); }
  auto size = in.tellg();
  in.seekg(0);
  count = static_cast<int64_t>(size) / (11 * static_cast<int64_t>(sizeof(double)));
  std::vector<double> data(static_cast<size_t>(count) * 11);
  in.read(reinterpret_cast<char *>(data.data()), size);
  return data;
}

std::vector<std::string> split(const std::string &s, char sep) {
  std::vector<std::string> out;
  std::string cur;
  for (char ch : s) {
    if (ch == sep) { out.push_back(cur); cur.clear(); }
    else cur += ch;
  }
  out.push_back(cur);
  return out;
}

std::string guid(int n) {
  char buf[40];
  std::snprintf(buf, sizeof(buf), "{S12SPIKE-%04d-4000-8000-%012d}", n, n);
  return buf;
}

// Per-point staging: 10 double slots
//   0,1,2 coords (or range/az/el)  3 intensity  4,5,6 colors  7 timestamp  8 returnIndex  9 returnCount
// and 3 int32 slots: 0 cartesianInvalidState  1 isIntensityInvalid  2 isColorInvalid
struct ScanSpec {
  std::string name;
  int64_t count = 0;
  double tx = 0, ty = 0, tz = 0;
  bool color = false, intensity = false, returns = false, stamps = false;
  bool spherical = false, invalidFlags = false;
  bool hasLimits = false;
  double lo = 0, hi = 0;
  // fill(start, n, dbuf, ibuf): stage n points beginning at global index start
  std::function<void(int64_t, int64_t, double *, int32_t *)> fill;
};

void writeScan(e57::ImageFile &imf, e57::VectorNode &data3D, const ScanSpec &spec, int index) {
  e57::StructureNode scan(imf);
  data3D.append(scan);
  scan.set("name", e57::StringNode(imf, spec.name));
  scan.set("guid", e57::StringNode(imf, guid(index + 1)));

  e57::StructureNode pose(imf);
  e57::StructureNode rotation(imf);
  rotation.set("w", e57::FloatNode(imf, 1.0));
  rotation.set("x", e57::FloatNode(imf, 0.0));
  rotation.set("y", e57::FloatNode(imf, 0.0));
  rotation.set("z", e57::FloatNode(imf, 0.0));
  e57::StructureNode translation(imf);
  translation.set("x", e57::FloatNode(imf, spec.tx));
  translation.set("y", e57::FloatNode(imf, spec.ty));
  translation.set("z", e57::FloatNode(imf, spec.tz));
  pose.set("rotation", rotation);
  pose.set("translation", translation);
  scan.set("pose", pose);

  if (spec.intensity && spec.hasLimits) {
    e57::StructureNode limits(imf);
    limits.set("intensityMinimum", e57::FloatNode(imf, spec.lo));
    limits.set("intensityMaximum", e57::FloatNode(imf, spec.hi));
    scan.set("intensityLimits", limits);
  }
  if (spec.color) {
    e57::StructureNode limits(imf);
    limits.set("colorRedMinimum", e57::FloatNode(imf, 0.0));
    limits.set("colorRedMaximum", e57::FloatNode(imf, 1.0));
    limits.set("colorGreenMinimum", e57::FloatNode(imf, 0.0));
    limits.set("colorGreenMaximum", e57::FloatNode(imf, 1.0));
    limits.set("colorBlueMinimum", e57::FloatNode(imf, 0.0));
    limits.set("colorBlueMaximum", e57::FloatNode(imf, 1.0));
    scan.set("colorLimits", limits);
  }

  e57::StructureNode proto(imf);
  const double big = 1e9;
  if (spec.spherical) {
    proto.set("sphericalRange", e57::FloatNode(imf, 0.0, e57::E57_DOUBLE, 0.0, big));
    proto.set("sphericalAzimuth", e57::FloatNode(imf, 0.0, e57::E57_DOUBLE, -M_PI, M_PI));
    proto.set("sphericalElevation", e57::FloatNode(imf, 0.0, e57::E57_DOUBLE, -M_PI / 2, M_PI / 2));
  } else {
    proto.set("cartesianX", e57::FloatNode(imf, 0.0, e57::E57_DOUBLE, -big, big));
    proto.set("cartesianY", e57::FloatNode(imf, 0.0, e57::E57_DOUBLE, -big, big));
    proto.set("cartesianZ", e57::FloatNode(imf, 0.0, e57::E57_DOUBLE, -big, big));
  }
  if (spec.invalidFlags) proto.set("cartesianInvalidState", e57::IntegerNode(imf, 0, 0, 1));
  if (spec.intensity) proto.set("intensity", e57::FloatNode(imf, 0.0, e57::E57_DOUBLE, -big, big));
  if (spec.invalidFlags) proto.set("isIntensityInvalid", e57::IntegerNode(imf, 0, 0, 1));
  if (spec.color) {
    proto.set("colorRed", e57::FloatNode(imf, 0.0, e57::E57_DOUBLE, 0.0, 1.0));
    proto.set("colorGreen", e57::FloatNode(imf, 0.0, e57::E57_DOUBLE, 0.0, 1.0));
    proto.set("colorBlue", e57::FloatNode(imf, 0.0, e57::E57_DOUBLE, 0.0, 1.0));
  }
  if (spec.invalidFlags) proto.set("isColorInvalid", e57::IntegerNode(imf, 0, 0, 1));
  if (spec.returns) {
    proto.set("returnIndex", e57::IntegerNode(imf, 0, 0, 127));
    proto.set("returnCount", e57::IntegerNode(imf, 0, 0, 127));
  }
  if (spec.stamps) proto.set("timeStamp", e57::FloatNode(imf, 0.0, e57::E57_DOUBLE, 0.0, 1e12));

  e57::VectorNode codecs(imf, true);
  e57::CompressedVectorNode points(imf, proto, codecs);
  scan.set("points", points);

  const int64_t chunk = 1'000'000;
  std::vector<double> dbuf(static_cast<size_t>(chunk) * 10);
  std::vector<int32_t> ibuf(static_cast<size_t>(chunk) * 3);
  std::vector<e57::SourceDestBuffer> sbufs;
  auto addD = [&](const char *field, int slot) {
    sbufs.emplace_back(imf, field, dbuf.data() + slot, static_cast<size_t>(chunk), true, false,
                       sizeof(double) * 10);
  };
  auto addI = [&](const char *field, int slot) {
    sbufs.emplace_back(imf, field, ibuf.data() + slot, static_cast<size_t>(chunk), true, false,
                       sizeof(int32_t) * 3);
  };
  if (spec.spherical) {
    addD("sphericalRange", 0); addD("sphericalAzimuth", 1); addD("sphericalElevation", 2);
  } else {
    addD("cartesianX", 0); addD("cartesianY", 1); addD("cartesianZ", 2);
  }
  if (spec.invalidFlags) addI("cartesianInvalidState", 0);
  if (spec.intensity) addD("intensity", 3);
  if (spec.invalidFlags) addI("isIntensityInvalid", 1);
  if (spec.color) { addD("colorRed", 4); addD("colorGreen", 5); addD("colorBlue", 6); }
  if (spec.invalidFlags) addI("isColorInvalid", 2);
  if (spec.returns) { addD("returnIndex", 8); addD("returnCount", 9); }
  if (spec.stamps) addD("timeStamp", 7);

  auto writer = points.writer(sbufs);
  int64_t doneCount = 0;
  while (doneCount < spec.count) {
    int64_t n = std::min(chunk, spec.count - doneCount);
    spec.fill(doneCount, n, dbuf.data(), ibuf.data());
    writer.write(static_cast<size_t>(n));
    doneCount += n;
  }
  if (spec.count == 0) writer.write(0);
  writer.close();
}

void openOut(const std::string &path, e57::ImageFile &imf, e57::VectorNode &data3D) {
  auto root = imf.root();
  root.set("formatName", e57::StringNode(imf, "ASTM E57 3D Imaging Data File"));
  root.set("guid", e57::StringNode(imf, guid(99)));
  root.set("versionMajor", e57::IntegerNode(imf, 1));
  root.set("versionMinor", e57::IntegerNode(imf, 0));
  data3D = e57::VectorNode(imf, true);
  root.set("data3D", data3D);
  e57::VectorNode images2D(imf, true);
  root.set("images2D", images2D);
  (void)path;
}

ScanSpec fromRecords(const std::string &name, const std::vector<double> &rec, int64_t count) {
  ScanSpec spec;
  spec.name = name;
  spec.count = count;
  spec.fill = [rec](int64_t start, int64_t n, double *d, int32_t *) {
    for (int64_t i = 0; i < n; i++) {
      const double *r = &rec[static_cast<size_t>(start + i) * 11];
      double *o = d + static_cast<size_t>(i) * 10;
      o[0] = r[0]; o[1] = r[1]; o[2] = r[2];
      o[3] = r[6];
      o[4] = r[3]; o[5] = r[4]; o[6] = r[5];
      o[7] = r[9];
      o[8] = r[7]; o[9] = r[8];
    }
  };
  return spec;
}

}  // namespace

int main(int argc, char **argv) {
  if (argc < 3) { std::cerr << "usage\n"; return 2; }
  std::string mode = argv[1];
  try {
    e57::ImageFile imf(argv[2], "w");
    e57::VectorNode data3D = [&] {
      e57::VectorNode v(imf, true);
      openOut(argv[2], imf, v);
      return v;
    }();

    if (mode == "write") {
      std::string limits = argv[3];
      bool hasLimits = limits != "none";
      double lo = 0, hi = 0;
      if (hasLimits) { auto p = split(limits, ','); lo = std::stod(p[0]); hi = std::stod(p[1]); }
      for (int a = 4; a < argc; a++) {
        auto parts = split(argv[a], '|');
        auto trans = split(parts[2], ',');
        std::string flags = parts[3];
        int64_t count = 0;
        auto rec = readBin(parts[1], count);
        auto spec = fromRecords(parts[0], rec, count);
        spec.tx = std::stod(trans[0]); spec.ty = std::stod(trans[1]); spec.tz = std::stod(trans[2]);
        spec.color = flags.find('c') != std::string::npos;
        spec.intensity = flags.find('i') != std::string::npos;
        spec.returns = flags.find('r') != std::string::npos;
        spec.stamps = flags.find('t') != std::string::npos;
        spec.hasLimits = hasLimits; spec.lo = lo; spec.hi = hi;
        writeScan(imf, data3D, spec, a - 4);
        std::cout << "scan " << spec.name << " points=" << spec.count << "\n";
      }
    } else if (mode == "spherical") {
      int64_t count = 0;
      auto rec = readBin(argv[3], count);
      auto spec = fromRecords("SphericalScan", rec, count);
      spec.spherical = true;
      writeScan(imf, data3D, spec, 0);
      std::cout << "spherical points=" << count << "\n";
    } else if (mode == "invalid") {
      ScanSpec spec;
      spec.name = "InvalidFlagsScan";
      spec.count = 100;
      spec.color = spec.intensity = true;
      spec.invalidFlags = true;
      spec.hasLimits = true; spec.lo = 0.0; spec.hi = 10000.0;
      spec.fill = [](int64_t start, int64_t n, double *d, int32_t *ib) {
        for (int64_t i = 0; i < n; i++) {
          int64_t g = start + i;
          double *o = d + static_cast<size_t>(i) * 10;
          o[0] = 10.0 + g * 0.01; o[1] = 20.0; o[2] = 5.0;
          o[3] = 2500.0;
          o[4] = 40000.0 / 65535.0; o[5] = 30000.0 / 65535.0; o[6] = 20000.0 / 65535.0;
          int32_t *f = ib + static_cast<size_t>(i) * 3;
          f[0] = f[1] = f[2] = 0;
          if (g < 5) { f[0] = 1; o[0] = 999999.0; }
          if (g >= 10 && g < 15) f[2] = 1;
          if (g >= 20 && g < 25) f[1] = 1;
        }
      };
      writeScan(imf, data3D, spec, 0);
      std::cout << "invalid points=100\n";
    } else if (mode == "empty") {
      ScanSpec spec;
      spec.name = "EmptyScan";
      spec.count = 0;
      spec.color = spec.intensity = true;
      spec.hasLimits = true; spec.lo = 0.0; spec.hi = 10000.0;
      spec.fill = [](int64_t, int64_t, double *, int32_t *) {};
      writeScan(imf, data3D, spec, 0);
      std::cout << "empty written\n";
    } else if (mode == "large") {
      const int64_t total = std::stoll(argv[3]);
      ScanSpec spec;
      spec.name = "LargeScan";
      spec.count = total;
      spec.color = spec.intensity = true;
      spec.hasLimits = true; spec.lo = 0.0; spec.hi = 10000.0;
      spec.fill = [](int64_t start, int64_t n, double *d, int32_t *) {
        for (int64_t i = 0; i < n; i++) {
          int64_t g = start + i;
          double *o = d + static_cast<size_t>(i) * 10;
          o[0] = (g % 10000) * 0.05 + (g % 89) * 0.0007;
          o[1] = ((g / 10000) % 10000) * 0.05 + (g % 57) * 0.0009;
          o[2] = (g % 977) * 0.01;
          o[3] = 1000.0 + (g % 4000);
          o[4] = (g % 65536) / 65535.0;
          o[5] = ((g * 7) % 65536) / 65535.0;
          o[6] = ((g * 13) % 65536) / 65535.0;
        }
      };
      writeScan(imf, data3D, spec, 0);
      std::cout << "large points=" << total << "\n";
    } else {
      std::cerr << "unknown mode\n";
      return 2;
    }
    imf.close();
    return 0;
  } catch (const std::exception &exc) {
    std::cerr << "exception: " << exc.what() << "\n";
    return 1;
  }
}
