// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compat: minimal std::unique_ptr-backed boost::scoped_array.
#pragma once

#include <cstddef>
#include <memory>

namespace boost
{
template <typename T>
class scoped_array
{
public:
    scoped_array() = default;
    explicit scoped_array( T* aPtr ) : m_ptr( aPtr ) {}

    scoped_array( const scoped_array& ) = delete;
    scoped_array& operator=( const scoped_array& ) = delete;

    void reset( T* aPtr = nullptr ) { m_ptr.reset( aPtr ); }
    T* get() const { return m_ptr.get(); }
    T& operator[]( std::ptrdiff_t aIndex ) const { return m_ptr[aIndex]; }
    explicit operator bool() const { return static_cast<bool>( m_ptr ); }

private:
    std::unique_ptr<T[]> m_ptr;
};
} // namespace boost
