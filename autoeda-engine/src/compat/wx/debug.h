// autoeda-engine compat (forked from kicad-wasm/src/wxshim): headless wxASSERT / logging stubs
#pragma once

#include "wx/defs.h"

#ifndef wxASSERT
#define wxASSERT( cond ) assert( cond )
#endif

#ifndef wxASSERT_MSG
#define wxASSERT_MSG( cond, msg ) ( (void) (msg), assert( cond ) )
#endif

#ifndef wxFAIL
#define wxFAIL assert( false )
#endif

#ifndef wxFAIL_MSG
#define wxFAIL_MSG( msg ) ( (void) (msg), assert( false ) )
#endif

#ifndef wxCHECK
#define wxCHECK( cond, ret ) if( !( cond ) ) return ret
#endif

#ifndef wxCHECK_MSG
#define wxCHECK_MSG( cond, ret, msg ) if( !( cond ) ) return ret
#endif

#ifndef wxCHECK_RET
#define wxCHECK_RET( cond, msg ) if( !( cond ) ) return
#endif

#ifndef wxLogVerbose
#define wxLogVerbose( ... ) ( (void) 0 )
#endif

#ifndef wxLogDebug
#define wxLogDebug( ... ) ( (void) 0 )
#endif

#ifndef wxLogTrace
#define wxLogTrace( ... ) ( (void) 0 )
#endif

#ifndef wxLogWarning
#define wxLogWarning( ... ) ( (void) 0 )
#endif

#ifndef wxLogError
#define wxLogError( ... ) ( (void) 0 )
#endif
