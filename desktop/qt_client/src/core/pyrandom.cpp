#include "core/pyrandom.h"

#include <QCryptographicHash>

namespace py {

static const int N = 624;
static const int M = 397;
static const uint32_t MATRIX_A = 0x9908b0dfU;
static const uint32_t UPPER_MASK = 0x80000000U;
static const uint32_t LOWER_MASK = 0x7fffffffU;

Random::Random(const QByteArray &utf8Seed)
{
    // random.seed(str, version=2)：a = int.from_bytes(a + sha512(a).digest(), 'big')
    QByteArray all = utf8Seed + QCryptographicHash::hash(utf8Seed, QCryptographicHash::Sha512);
    // 大整数 → 32 位字，低位在前（CPython random_seed 里的 _PyLong_AsByteArray 小端）
    int start = 0;
    while (start < all.size() && uchar(all[start]) == 0)
        ++start;
    std::vector<uint32_t> key;
    for (int end = all.size(); end > start; end -= 4) {
        uint32_t w = 0;
        int from = qMax(start, end - 4);
        for (int i = from; i < end; ++i)
            w = (w << 8) | uchar(all[i]);
        key.push_back(w);
    }
    if (key.empty())
        key.push_back(0);
    init_by_array(key);
}

void Random::init_genrand(uint32_t s)
{
    mt[0] = s;
    for (mti = 1; mti < N; mti++)
        mt[mti] = (1812433253U * (mt[mti - 1] ^ (mt[mti - 1] >> 30)) + uint32_t(mti));
}

void Random::init_by_array(const std::vector<uint32_t> &key)
{
    const size_t key_length = key.size();
    init_genrand(19650218U);
    size_t i = 1, j = 0;
    size_t k = (N > key_length ? N : key_length);
    for (; k; k--) {
        mt[i] = (mt[i] ^ ((mt[i - 1] ^ (mt[i - 1] >> 30)) * 1664525U)) + key[j] + uint32_t(j);
        i++;
        j++;
        if (i >= size_t(N)) {
            mt[0] = mt[N - 1];
            i = 1;
        }
        if (j >= key_length)
            j = 0;
    }
    for (k = N - 1; k; k--) {
        mt[i] = (mt[i] ^ ((mt[i - 1] ^ (mt[i - 1] >> 30)) * 1566083941U)) - uint32_t(i);
        i++;
        if (i >= size_t(N)) {
            mt[0] = mt[N - 1];
            i = 1;
        }
    }
    mt[0] = 0x80000000U;
    mti = N;
}

uint32_t Random::genrand_uint32()
{
    static const uint32_t mag01[2] = {0x0U, MATRIX_A};
    uint32_t y;
    if (mti >= N) {
        int kk;
        for (kk = 0; kk < N - M; kk++) {
            y = (mt[kk] & UPPER_MASK) | (mt[kk + 1] & LOWER_MASK);
            mt[kk] = mt[kk + M] ^ (y >> 1) ^ mag01[y & 0x1U];
        }
        for (; kk < N - 1; kk++) {
            y = (mt[kk] & UPPER_MASK) | (mt[kk + 1] & LOWER_MASK);
            mt[kk] = mt[kk + (M - N)] ^ (y >> 1) ^ mag01[y & 0x1U];
        }
        y = (mt[N - 1] & UPPER_MASK) | (mt[0] & LOWER_MASK);
        mt[N - 1] = mt[M - 1] ^ (y >> 1) ^ mag01[y & 0x1U];
        mti = 0;
    }
    y = mt[mti++];
    y ^= (y >> 11);
    y ^= (y << 7) & 0x9d2c5680U;
    y ^= (y << 15) & 0xefc60000U;
    y ^= (y >> 18);
    return y;
}

uint32_t Random::getrandbits(int k)
{
    if (k <= 0)
        return 0;
    return genrand_uint32() >> (32 - k);
}

uint32_t Random::randbelow(uint32_t n)
{
    if (n == 0)
        return 0;
    int k = 0;
    for (uint32_t t = n; t; t >>= 1)
        ++k;                                    // n.bit_length()
    uint32_t r = getrandbits(k);
    while (r >= n)
        r = getrandbits(k);
    return r;
}

} // namespace py
