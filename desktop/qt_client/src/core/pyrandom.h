#pragma once
// Python random.Random(str 种子) 的逐位复刻。
//
// 乱序要和 Python 版、网页版对得上：同一个学生不管开哪个客户端，题目顺序都一样
// （断电后换一台装了另一版客户端的机器接着考，顺序也不能变）。所以 MT19937、
// 字符串种子的折算（version 2：字节 + sha512 摘要）、shuffle 里的 _randbelow
// 都按 CPython 的实现照抄。

#include <QByteArray>
#include <cstdint>
#include <vector>

namespace py {

class Random {
public:
    explicit Random(const QByteArray &utf8Seed);

    uint32_t genrand_uint32();
    // getrandbits(k)，k <= 32
    uint32_t getrandbits(int k);
    // _randbelow(n)
    uint32_t randbelow(uint32_t n);

    template <typename T>
    void shuffle(std::vector<T> &x)
    {
        for (size_t i = x.size(); i-- > 1;) {
            size_t j = randbelow(uint32_t(i + 1));
            std::swap(x[i], x[j]);
        }
    }

private:
    void init_genrand(uint32_t s);
    void init_by_array(const std::vector<uint32_t> &key);

    uint32_t mt[624];
    int mti = 625;
};

} // namespace py
