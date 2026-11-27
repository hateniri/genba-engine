// e57norm: E57 -> normalized LAS converter
// Implements PRODUCT-STAGE3-DESIGN section 3.3 normalization rules exactly:
//  - apply each scan's rigid transform, merge all scans in file order, no dedup
//  - cartesian preferred; spherical converted to cartesian when cartesian absent
//  - drop points with either coordinate invalid flag set or non-finite coordinates
//  - LAS scale 0.001 on all axes; offset = center of the merged valid range
//  - color -> 16-bit linear via per-channel limits from colorLimits or the prototype
//  - intensity -> per-scan declared limits or measured min/max across scans without declared limits,
//    linear to 0..65535; never invent values for scans without the element
//  - return index/count and time stamp move to LAS where slots exist
//  - everything else with no LAS home is reported in the meta JSON as dropped
// Usage: e57norm <in.e57> <out.las> <meta.json>
#include <E57Format/E57Format.h>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <map>
#include <set>
#include <string>
#include <vector>

using namespace e57;

static const double SCALE = 0.001;
static const size_t CHUNK = 500000;
static const char* COLOR_FIELDS[] = {"colorRed", "colorGreen", "colorBlue"};
static const std::set<std::string> POINT_FIELDS = {
  "cartesianX", "cartesianY", "cartesianZ", "cartesianInvalidState",
  "sphericalRange", "sphericalAzimuth", "sphericalElevation", "sphericalInvalidState",
  "intensity", "isIntensityInvalid", "colorRed", "colorGreen", "colorBlue", "isColorInvalid",
  "returnIndex", "returnCount", "timeStamp", "isTimeStampInvalid"};

struct ScanInfo {
  std::string name;
  int64_t recordCount = 0;
  // pose
  double qw = 1, qx = 0, qy = 0, qz = 0, tx = 0, ty = 0, tz = 0;
  bool hasCartesian = false, hasSpherical = false;
  bool hasCartInvalid = false, hasSphInvalid = false;
  bool hasIntensity = false, hasColor = false, hasReturn = false, hasTime = false;
  bool checkFloatColor[3] = {};
  bool hasIntensityLimits = false;
  double intLo = 0, intHi = 0;
  double colLo[3] = {0, 0, 0}, colHi[3] = {1, 1, 1};
  int64_t droppedInvalid = 0;
  int64_t validPoints = 0;
  int64_t validIntensity = 0;
  std::string intensityMethod = "none";
};

static double nodeDouble(Node n) {
  if (n.type() == TypeFloat) return FloatNode(n).value();
  if (n.type() == TypeScaledInteger) return ScaledIntegerNode(n).scaledValue();
  if (n.type() == TypeInteger) return (double)IntegerNode(n).value();
  return std::numeric_limits<double>::quiet_NaN();
}

static std::string jsonEscape(const std::string& s) {
  std::string o;
  for (char c : s) {
    if (c == '"' || c == '\\') { o += '\\'; o += c; }
    else if ((unsigned char)c < 0x20) { char b[8]; snprintf(b, 8, "\\u%04x", static_cast<unsigned>(static_cast<unsigned char>(c))); o += b; }
    else o += c;
  }
  return o;
}

// Read all points of one scan into per-field double buffers, chunk by chunk.
// cb(fieldIndex->vector<double> per field, count) returns false to stop.
struct ScanReader {
  CompressedVectorNode points;
  std::vector<std::string> fields;
  std::map<std::string, int> idx;
  std::vector<std::vector<double>> bufs;
  std::vector<SourceDestBuffer> sdb;
  ScanReader(ImageFile imf, StructureNode s)
      : points(CompressedVectorNode(s.get("points"))) {
    StructureNode proto = StructureNode(points.prototype());
    for (int64_t i = 0; i < proto.childCount(); i++) {
      std::string fn = proto.get(i).elementName();
      if (!POINT_FIELDS.count(fn)) continue;
      fields.push_back(fn);
      idx[fn] = (int)fields.size() - 1;
    }
    bufs.assign(fields.size(), {});
    for (size_t i = 0; i < fields.size(); i++) {
      bufs[i].assign(CHUNK, 0.0);
      sdb.push_back(SourceDestBuffer(imf, fields[i], bufs[i].data(), CHUNK, true, true));
    }
  }
  template <typename F> void forEachChunk(F&& cb) {
    CompressedVectorReader reader = points.reader(sdb);
    unsigned n;
    while ((n = reader.read()) > 0) {
      if (!cb(bufs, n)) break;
    }
    reader.close();
  }
  const std::vector<double>* get(const std::vector<std::vector<double>>& b, const char* name) const {
    auto it = idx.find(name);
    return it == idx.end() ? nullptr : &b[it->second];
  }
};

static void applyPose(const ScanInfo& s, double x, double y, double z,
                      double& ox, double& oy, double& oz) {
  // rotation matrix from quaternion (w,x,y,z), assumed normalized
  double w = s.qw, a = s.qx, b = s.qy, c = s.qz;
  double r00 = 1 - 2 * (b * b + c * c), r01 = 2 * (a * b - w * c), r02 = 2 * (a * c + w * b);
  double r10 = 2 * (a * b + w * c), r11 = 1 - 2 * (a * a + c * c), r12 = 2 * (b * c - w * a);
  double r20 = 2 * (a * c - w * b), r21 = 2 * (b * c + w * a), r22 = 1 - 2 * (a * a + b * b);
  ox = r00 * x + r01 * y + r02 * z + s.tx;
  oy = r10 * x + r11 * y + r12 * z + s.ty;
  oz = r20 * x + r21 * y + r22 * z + s.tz;
}

// Return the reason a point was dropped, or nullptr for valid world coordinates.
static const char* pointXYZ(const ScanReader& sr, const ScanInfo& si,
                            const std::vector<std::vector<double>>& b, size_t i,
                            double& ox, double& oy, double& oz) {
  if (si.hasCartInvalid && (*sr.get(b, "cartesianInvalidState"))[i] != 0) return "cartesianInvalidState";
  if (si.hasSphInvalid && (*sr.get(b, "sphericalInvalidState"))[i] != 0) return "sphericalInvalidState";
  if (si.hasCartesian) {
    double x = (*sr.get(b, "cartesianX"))[i];
    double y = (*sr.get(b, "cartesianY"))[i];
    double z = (*sr.get(b, "cartesianZ"))[i];
    applyPose(si, x, y, z, ox, oy, oz);
  } else {
    double r = (*sr.get(b, "sphericalRange"))[i];
    double az = (*sr.get(b, "sphericalAzimuth"))[i];
    double el = (*sr.get(b, "sphericalElevation"))[i];
    double ce = std::cos(el);
    applyPose(si, r * ce * std::cos(az), r * ce * std::sin(az), r * std::sin(el), ox, oy, oz);
  }
  return std::isfinite(ox) && std::isfinite(oy) && std::isfinite(oz) ? nullptr : "非有限の座標";
}

static void writeIntensity(std::ostream& out, const std::string& method, double low, double high) {
  out << "{\"method\": \"" << method << "\", \"min\": ";
  if (method == "none") out << "null, \"max\": null}";
  else out << low << ", \"max\": " << high << "}";
}

static int fail(std::string reason) {
  for (char& c : reason) if (c == '\n' || c == '\r') c = ' ';
  std::cerr << reason << '\n';
  return 1;
}

int main(int argc, char** argv) {
  if (argc != 4) { std::cerr << "usage: e57norm in.e57 out.las meta.json\n"; return 2; }
  try {
    ImageFile imf(argv[1], "r");
    StructureNode root = imf.root();
    if (!root.isDefined("data3D")) return fail("E57 contains no points (no data3D)");
    VectorNode data3D = VectorNode(root.get("data3D"));
    int64_t imageCount = 0;
    if (root.isDefined("images2D")) imageCount = VectorNode(root.get("images2D")).childCount();

    std::vector<ScanInfo> scans;
    std::vector<StructureNode> scanNodes;
    bool anyColor = false, anyTime = false, anyIntensity = false;
    std::vector<std::string> warnings;
    if (imageCount > 0) warnings.push_back("E57 内の画像 " + std::to_string(imageCount) + " 件は取り込みません");
    std::set<std::string> allDropped;
    for (int64_t s = 0; s < data3D.childCount(); s++) {
      StructureNode scan = StructureNode(data3D.get(s));
      scanNodes.push_back(scan);
      ScanInfo si;
      if (scan.isDefined("name")) si.name = StringNode(scan.get("name")).value();
      if (scan.isDefined("pose")) {
        StructureNode pose = StructureNode(scan.get("pose"));
        if (pose.isDefined("rotation")) {
          StructureNode rot = StructureNode(pose.get("rotation"));
          si.qw = nodeDouble(rot.get("w")); si.qx = nodeDouble(rot.get("x"));
          si.qy = nodeDouble(rot.get("y")); si.qz = nodeDouble(rot.get("z"));
          const double norm = std::hypot(std::hypot(si.qw, si.qx), std::hypot(si.qy, si.qz));
          if (!std::isfinite(si.qw) || !std::isfinite(si.qx) ||
              !std::isfinite(si.qy) || !std::isfinite(si.qz) || !std::isfinite(norm) || std::abs(norm - 1) > 0.001) {
            return fail("E57 scan " + std::to_string(s + 1) + " has an invalid rotation quaternion");
          }
          si.qw /= norm; si.qx /= norm; si.qy /= norm; si.qz /= norm;
        }
        if (pose.isDefined("translation")) {
          StructureNode tr = StructureNode(pose.get("translation"));
          si.tx = nodeDouble(tr.get("x")); si.ty = nodeDouble(tr.get("y")); si.tz = nodeDouble(tr.get("z"));
          if (!std::isfinite(si.tx) || !std::isfinite(si.ty) || !std::isfinite(si.tz)) {
            return fail("E57 scan " + std::to_string(s + 1) + " has a non-finite translation");
          }
        }
      }
      CompressedVectorNode points = CompressedVectorNode(scan.get("points"));
      si.recordCount = points.childCount();
      StructureNode proto = StructureNode(points.prototype());
      std::set<std::string> fset;
      for (int64_t i = 0; i < proto.childCount(); i++) {
        std::string fn = proto.get(i).elementName();
        fset.insert(fn);
      }
      si.hasCartesian = fset.count("cartesianX") && fset.count("cartesianY") && fset.count("cartesianZ");
      si.hasSpherical = fset.count("sphericalRange") && fset.count("sphericalAzimuth") && fset.count("sphericalElevation");
      si.hasIntensity = fset.count("intensity") > 0;
      si.hasColor = fset.count("colorRed") && fset.count("colorGreen") && fset.count("colorBlue");
      si.hasReturn = fset.count("returnIndex") && fset.count("returnCount");
      si.hasTime = fset.count("timeStamp") > 0;
      si.hasCartInvalid = fset.count("cartesianInvalidState") > 0;
      si.hasSphInvalid = fset.count("sphericalInvalidState") > 0;
      if (si.recordCount && !si.hasCartesian && !si.hasSpherical) {
        return fail("E57 scan " + std::to_string(s + 1) + " has no readable coordinates");
      }
      if (si.hasIntensity && scan.isDefined("intensityLimits")) {
        StructureNode lim = StructureNode(scan.get("intensityLimits"));
        if (lim.isDefined("intensityMinimum") && lim.isDefined("intensityMaximum")) {
          si.intLo = nodeDouble(lim.get("intensityMinimum"));
          si.intHi = nodeDouble(lim.get("intensityMaximum"));
          si.hasIntensityLimits = std::isfinite(si.intLo) && std::isfinite(si.intHi);
        }
        if (!si.hasIntensityLimits) {
          warnings.push_back("E57 のスキャン " + std::to_string(s + 1) +
                             " の強度の宣言範囲に欠けまたは非有限の値があるため、実測範囲を使います");
        }
      }
      if (si.hasColor) {
        const bool hasLimits = scan.isDefined("colorLimits");
        StructureNode lim = hasLimits ? StructureNode(scan.get("colorLimits")) : StructureNode(imf);
        const char* mins[3] = {"colorRedMinimum", "colorGreenMinimum", "colorBlueMinimum"};
        const char* maxs[3] = {"colorRedMaximum", "colorGreenMaximum", "colorBlueMaximum"};
        for (int c = 0; c < 3; c++) {
          if (lim.isDefined(mins[c]) && lim.isDefined(maxs[c])) {
            const double lo = nodeDouble(lim.get(mins[c]));
            const double hi = nodeDouble(lim.get(maxs[c]));
            if (std::isfinite(lo) && std::isfinite(hi) && hi > lo) {
              si.colLo[c] = lo;
              si.colHi[c] = hi;
              continue;
            }
          }
          Node channel = proto.get(COLOR_FIELDS[c]);
          if (channel.type() == TypeInteger) {
            IntegerNode integer(channel);
            si.colLo[c] = integer.minimum();
            si.colHi[c] = integer.maximum();
          } else if (channel.type() == TypeScaledInteger) {
            ScaledIntegerNode integer(channel);
            si.colLo[c] = integer.scaledMinimum();
            si.colHi[c] = integer.scaledMaximum();
          } else {
            si.checkFloatColor[c] = channel.type() == TypeFloat;
          }
          if (!std::isfinite(si.colLo[c]) || !std::isfinite(si.colHi[c]) || si.colHi[c] <= si.colLo[c]) {
            si.hasColor = false;
            warnings.push_back("E57 のスキャン " + std::to_string(s + 1) +
                               " の色は取り込みません（色の要素に有効な換算範囲がありません）");
            break;
          }
        }
      }
      // dropped = fields with no LAS home that we do not consume at all
      for (const auto& field : fset) if (!POINT_FIELDS.count(field)) allDropped.insert(field);
      if (!si.hasReturn) {
        for (const auto* field : {"returnIndex", "returnCount"}) {
          if (fset.count(field)) allDropped.insert(field);
        }
      }
      if (!si.hasColor) {
        for (const auto* field : {"colorRed", "colorGreen", "colorBlue"}) {
          if (fset.count(field)) allDropped.insert(field);
        }
      }
      scans.push_back(si);
    }

    // ---- pass 1: merged bounds of valid points + measured intensity range
    const double infinity = std::numeric_limits<double>::infinity();
    double mn[3] = {infinity, infinity, infinity}, mx[3] = {-infinity, -infinity, -infinity};
    double measLo = infinity, measHi = -infinity;
    int64_t totalInput = 0;
    int64_t totalValid = 0;
    std::map<std::string, int64_t> invalidAttributes;
    for (size_t s = 0; s < scans.size(); s++) {
      ScanInfo& si = scans[s];
      if (!si.recordCount) continue;
      ScanReader sr(imf, scanNodes[s]);
      sr.forEachChunk([&](const std::vector<std::vector<double>>& b, unsigned n) {
        const std::vector<double>* inten = si.hasIntensity ? sr.get(b, "intensity") : nullptr;
        const auto* iInv = sr.get(b, "isIntensityInvalid");
        const auto* cInv = si.hasColor ? sr.get(b, "isColorInvalid") : nullptr;
        const std::vector<double>* floatColor[3] = {};
        if (si.hasColor) {
          for (int c = 0; c < 3; c++) {
            if (si.checkFloatColor[c]) floatColor[c] = sr.get(b, COLOR_FIELDS[c]);
          }
        }
        for (unsigned i = 0; i < n; i++) {
          double x, y, z;
          if (const char* reason = pointXYZ(sr, si, b, i, x, y, z)) {
            invalidAttributes[reason]++;
            si.droppedInvalid++;
            continue;
          }
          si.validPoints++;
          mn[0] = std::min(mn[0], x); mn[1] = std::min(mn[1], y); mn[2] = std::min(mn[2], z);
          mx[0] = std::max(mx[0], x); mx[1] = std::max(mx[1], y); mx[2] = std::max(mx[2], z);
          if (si.hasColor && (!cInv || (*cInv)[i] == 0)) {
            for (const auto* channel : floatColor) {
              if (!channel) continue;
              const double value = (*channel)[i];
              if (std::isfinite(value) && (value < 0 || value > 1)) {
                si.hasColor = false;
                warnings.push_back("E57 のスキャン " + std::to_string(s + 1) +
                                   " の色は取り込みません（0 ～ 1 の範囲外の値があります）");
                break;
              }
            }
          }
          if (inten) {
            if (iInv && (*iInv)[i] != 0) continue;
            double v = (*inten)[i];
            if (!std::isfinite(v)) continue;
            si.validIntensity++;
            if (!si.hasIntensityLimits) {
              measLo = std::min(measLo, v); measHi = std::max(measHi, v);
            }
          }
        }
        return true;
      });
      if (si.validPoints + si.droppedInvalid != si.recordCount) return fail("Cannot read all declared E57 points");
      totalInput += si.recordCount;
      totalValid += si.validPoints;
      if (!si.validPoints) continue;
      anyColor = anyColor || si.hasColor;
      anyTime = anyTime || si.hasTime;
      anyIntensity = anyIntensity || si.hasIntensity;
    }
    const auto warnMixed = [&](bool any, bool ScanInfo::*attribute, const char* name) {
      if (any && std::any_of(scans.begin(), scans.end(), [attribute](const ScanInfo& scan) {
            return scan.validPoints && !(scan.*attribute);
          })) {
        warnings.push_back(std::string("E57 内には") + name + "を含むスキャンと含まないスキャンが混在しています");
      }
    };
    warnMixed(anyColor, &ScanInfo::hasColor, "色情報");
    warnMixed(anyIntensity, &ScanInfo::hasIntensity, "強度情報");
    warnMixed(anyTime, &ScanInfo::hasTime, "時刻情報");

    if (!totalInput) return fail("E57 contains no points");
    if (!totalValid) return fail("E57 contains no valid points");
    if (totalValid > std::numeric_limits<uint32_t>::max()) {
      return fail("E57 point count exceeds the LAS 1.2 limit");
    }
    double off[3];
    for (int a = 0; a < 3; a++) {
      off[a] = mn[a] / 2 + mx[a] / 2;
      if ((mx[a] - off[a]) / SCALE >= std::numeric_limits<int32_t>::max() + 0.5 ||
          (mn[a] - off[a]) / SCALE <= std::numeric_limits<int32_t>::min() - 0.5) {
        return fail("E57 coordinates exceed the LAS range at scale 0.001");
      }
    }

    // Summarize the ranges used across the file. Each scan records its own method and range.
    std::string intMethod = "none";
    double useLo = infinity, useHi = -infinity;
    for (size_t s = 0; s < scans.size(); s++) {
      ScanInfo& si = scans[s];
      if (!si.hasIntensity || !si.validPoints) continue;
      const char* reason = nullptr;
      if (si.hasIntensityLimits && (!std::isfinite(si.intLo) || !std::isfinite(si.intHi) || si.intHi <= si.intLo)) {
        reason = "宣言範囲が無効です";
      } else if (!si.validIntensity) {
        reason = "有効な強度の値がありません";
      } else if (!si.hasIntensityLimits && measHi == measLo) {
        reason = "実測範囲の最大と最小が等しいため";
      }
      if (reason) {
        warnings.push_back("E57 のスキャン " + std::to_string(s + 1) + " の強度は取り込みません（" + reason + "）");
        continue;
      }
      if (!si.hasIntensityLimits) {
        si.intLo = measLo;
        si.intHi = measHi;
      }
      si.intensityMethod = si.hasIntensityLimits ? "declared" : "measured";
      if (intMethod == "none" || si.hasIntensityLimits) intMethod = si.intensityMethod;
      useLo = std::min(useLo, si.intLo);
      useHi = std::max(useHi, si.intHi);
    }
    if (!anyIntensity) warnings.push_back("E57 の強度は取り込みません（強度要素がありません）");

    // ---- pass 2: write LAS 1.2
    int fmt = anyTime ? (anyColor ? 3 : 1) : (anyColor ? 2 : 0);
    int recLen = fmt == 0 ? 20 : fmt == 1 ? 28 : fmt == 2 ? 26 : 34;
    std::ofstream out(argv[2], std::ios::binary);
    if (!out) { std::cerr << "cannot open output\n"; return 1; }
    std::vector<uint8_t> header(227, 0);
    memcpy(header.data(), "LASF", 4);
    header[24] = 1; header[25] = 2; // version 1.2
    memcpy(header.data() + 26, "e57norm", 7);
    memcpy(header.data() + 58, "genba-e57norm 1", 15);
    // header size at 94, offset at 96, vlr 100, format 104, reclen 105, count 107
    auto put16 = [&](int o, uint16_t v) { memcpy(header.data() + o, &v, 2); };
    auto put32 = [&](int o, uint32_t v) { memcpy(header.data() + o, &v, 4); };
    auto putD = [&](int o, double v) { memcpy(header.data() + o, &v, 8); };
    put16(94, 227); put32(96, 227); put32(100, 0);
    header[104] = (uint8_t)fmt; put16(105, (uint16_t)recLen);
    for (int a = 0; a < 3; a++) { putD(131 + a * 8, SCALE); putD(155 + a * 8, off[a]); }
    out.write((char*)header.data(), 227);

    std::vector<uint8_t> rec(recLen);
    int64_t written = 0;
    uint32_t byReturn[5] = {0}; // LAS 1.2: 5 entries, 20 bytes at offset 111
    std::vector<int64_t> scanOut(scans.size(), 0);
    int64_t clampedReturnIndex = 0, clampedReturnCount = 0;
    for (size_t s = 0; s < scans.size(); s++) {
      const ScanInfo& si = scans[s];
      if (!si.validPoints) continue;
      ScanReader sr(imf, scanNodes[s]);
      const double iLo = si.intLo, iHi = si.intHi;
      sr.forEachChunk([&](const std::vector<std::vector<double>>& b, unsigned n) {
        const std::vector<double>* inten = si.hasIntensity ? sr.get(b, "intensity") : nullptr;
        const std::vector<double>* iInv = si.hasIntensity ? sr.get(b, "isIntensityInvalid") : nullptr;
        const std::vector<double>* cR = si.hasColor ? sr.get(b, "colorRed") : nullptr;
        const std::vector<double>* cG = si.hasColor ? sr.get(b, "colorGreen") : nullptr;
        const std::vector<double>* cB = si.hasColor ? sr.get(b, "colorBlue") : nullptr;
        const std::vector<double>* cInv = si.hasColor ? sr.get(b, "isColorInvalid") : nullptr;
        const std::vector<double>* rIdx = si.hasReturn ? sr.get(b, "returnIndex") : nullptr;
        const std::vector<double>* rCnt = si.hasReturn ? sr.get(b, "returnCount") : nullptr;
        const std::vector<double>* tim = si.hasTime ? sr.get(b, "timeStamp") : nullptr;
        const std::vector<double>* tInv = si.hasTime ? sr.get(b, "isTimeStampInvalid") : nullptr;
        for (unsigned i = 0; i < n; i++) {
          double x, y, z;
          if (pointXYZ(sr, si, b, i, x, y, z)) continue;
          std::fill(rec.begin(), rec.end(), 0);
          int32_t xi = (int32_t)llround((x - off[0]) / SCALE);
          int32_t yi = (int32_t)llround((y - off[1]) / SCALE);
          int32_t zi = (int32_t)llround((z - off[2]) / SCALE);
          memcpy(rec.data() + 0, &xi, 4); memcpy(rec.data() + 4, &yi, 4); memcpy(rec.data() + 8, &zi, 4);
          uint16_t inten16 = 0;
          if (inten && ((iInv && (*iInv)[i] != 0) || !std::isfinite((*inten)[i]))) {
            invalidAttributes["isIntensityInvalid"]++;
          } else if (inten && si.intensityMethod != "none") {
            double v = ((*inten)[i] - iLo) / (iHi - iLo);
            v = std::max(0.0, std::min(1.0, v));
            inten16 = (uint16_t)llround(v * 65535.0);
          }
          memcpy(rec.data() + 12, &inten16, 2);
          int rn = 0, rc_ = 0;
          if (rIdx && !std::isnan((*rIdx)[i])) {
            const double index = std::round((*rIdx)[i]);
            if (index < 0 || index > 6) clampedReturnIndex++;
            rn = static_cast<int>(std::clamp(index, 0.0, 6.0)) + 1;
          }
          if (rCnt && !std::isnan((*rCnt)[i])) {
            const double count = std::round((*rCnt)[i]);
            if (count < 0 || count > 7) clampedReturnCount++;
            rc_ = static_cast<int>(std::clamp(count, 0.0, 7.0));
          }
          rec[14] = (uint8_t)(rn | (rc_ << 3));
          size_t p = 20;
          if (fmt == 1 || fmt == 3) {
            double t = 0;
            if (tim && ((tInv && (*tInv)[i] != 0) || !std::isfinite((*tim)[i]))) invalidAttributes["isTimeStampInvalid"]++;
            else if (tim) t = (*tim)[i];
            memcpy(rec.data() + p, &t, 8); p += 8;
          }
          if (fmt == 2 || fmt == 3) {
            const std::vector<double>* ch[3] = {cR, cG, cB};
            const bool bad = si.hasColor && ((cInv && (*cInv)[i] != 0) ||
                !std::isfinite((*cR)[i]) || !std::isfinite((*cG)[i]) || !std::isfinite((*cB)[i]));
            if (bad) invalidAttributes["isColorInvalid"]++;
            for (int c = 0; c < 3; c++) {
              uint16_t v16 = 0;
              if (ch[c] && !bad) {
                const double lo = si.colLo[c], hi = si.colHi[c];
                const double value = std::clamp((*ch[c])[i], lo, hi);
                const double width = hi - lo;
                // Halve the operands if finite limits span more than a double can hold.
                const double fraction = std::isfinite(width) ? (value - lo) / width
                    : (value / 2 - lo / 2) / (hi / 2 - lo / 2);
                v16 = (uint16_t)llround(fraction * 65535.0);
              }
              memcpy(rec.data() + p, &v16, 2); p += 2;
            }
          }
          out.write((char*)rec.data(), recLen);
          written++;
          scanOut[s]++;
          if (rn >= 1 && rn <= 5) byReturn[rn - 1]++;
        }
        return true;
      });
    }
    if (written != totalValid) return fail("Cannot write all valid E57 points");
    // Patch the LAS header with the quantized bounds and record counts.
    out.seekp(107);
    uint32_t wc = (uint32_t)written;
    out.write((char*)&wc, 4);
    out.write((char*)byReturn, 20);
    out.seekp(179);
    double bounds[6];
    for (int a = 0; a < 3; a++) {
      bounds[a * 2] = off[a] + llround((mx[a] - off[a]) / SCALE) * SCALE;
      bounds[a * 2 + 1] = off[a] + llround((mn[a] - off[a]) / SCALE) * SCALE;
    }
    out.write((char*)bounds, 48);
    out.close();
    if (!out) return fail("Cannot write normalized LAS");

    // ---- meta JSON
    for (const auto& [field, count] : invalidAttributes) {
      warnings.push_back(field + " の無効値 " + std::to_string(count) + " 件は取り込みません");
    }
    if (clampedReturnIndex) {
      warnings.push_back("returnIndex " + std::to_string(clampedReturnIndex) + " 件を LAS の範囲に丸めました");
    }
    if (clampedReturnCount) {
      warnings.push_back("returnCount " + std::to_string(clampedReturnCount) + " 件を LAS の範囲に丸めました");
    }
    std::ofstream mj(argv[3]);
    mj << std::setprecision(std::numeric_limits<double>::max_digits10);
    mj << "{\n  \"source_format\": \"e57\",\n  \"scans\": [";
    for (size_t s = 0; s < scans.size(); s++) {
      if (s) mj << ",";
      mj << "\n    {\"name\": \"" << jsonEscape(scans[s].name) << "\", \"points\": " << scans[s].recordCount
         << ", \"points_written\": " << scanOut[s] << ", \"dropped_invalid\": " << scans[s].droppedInvalid
         << ", \"intensity\": ";
      writeIntensity(mj, scans[s].intensityMethod, scans[s].intLo, scans[s].intHi);
      mj << "}";
    }
    mj << "\n  ],\n  \"images\": " << imageCount << ",\n  \"point_count\": " << written << ",\n";
    mj << "  \"quantization\": {\"scale\": [0.001, 0.001, 0.001], \"offset\": [" << off[0] << ", " << off[1] << ", " << off[2] << "]},\n";
    mj << "  \"intensity\": ";
    writeIntensity(mj, intMethod, useLo, useHi);
    mj << ",\n";
    mj << "  \"dropped_elements\": [";
    bool first = true;
    for (auto& d : allDropped) { if (!first) mj << ", "; mj << "\"" << jsonEscape(d) << "\""; first = false; }
    mj << "],\n  \"warnings\": [";
    for (size_t i = 0; i < warnings.size(); i++) {
      if (i) mj << ", ";
      mj << "\"" << jsonEscape(warnings[i]) << "\"";
    }
    mj << "]\n}\n";
    mj.close();
    if (!mj) return fail("Cannot write E57 metadata");
    std::cout << "points=" << written << " scans=" << scans.size() << " images=" << imageCount
              << " intensity=" << intMethod << "\n";
    imf.close();
    return 0;
  } catch (E57Exception& ex) {
    return fail(std::string("Cannot read E57: ") + ex.errorStr() + " (" + std::to_string(ex.errorCode()) + ")");
  } catch (const std::exception& ex) {
    return fail(ex.what());
  }
}
