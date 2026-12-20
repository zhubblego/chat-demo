package com.chatdemo.app.airplay.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CastingStateMachineTest {
    @Test
    fun normalLifecycleTransitions() {
        val machine = CastingStateMachine()
        assertEquals(CastingState.IDLE, machine.state)
        assertTrue(machine.transition(CastingState.AUTHORIZING))
        assertTrue(machine.transition(CastingState.STARTING))
        assertTrue(machine.transition(CastingState.WAITING_FOR_VIEWER))
        assertTrue(machine.transition(CastingState.CASTING))
        assertTrue(machine.transition(CastingState.PAUSED))
        assertTrue(machine.transition(CastingState.CASTING))
        assertTrue(machine.transition(CastingState.WAITING_FOR_VIEWER))
        assertTrue(machine.transition(CastingState.STOPPING))
        assertTrue(machine.transition(CastingState.IDLE))
    }

    @Test
    fun invalidTransitionsAreRejected() {
        val machine = CastingStateMachine()
        assertFalse(machine.transition(CastingState.CASTING))
        assertFalse(machine.transition(CastingState.STARTING))
        assertEquals(CastingState.IDLE, machine.state)

        assertTrue(machine.transition(CastingState.AUTHORIZING))
        assertFalse(machine.transition(CastingState.WAITING_FOR_VIEWER))
        assertTrue(machine.transition(CastingState.STARTING))
        assertFalse(machine.transition(CastingState.CASTING))
        assertFalse(machine.transition(CastingState.PAUSED))
    }

    @Test
    fun sameStateTransitionIsNoOpSuccess() {
        val machine = CastingStateMachine()
        assertTrue(machine.transition(CastingState.IDLE))
        assertEquals(CastingState.IDLE, machine.state)
    }

    @Test
    fun anyStateCanEnterErrorThenStopAndReturnToIdle() {
        val machine = CastingStateMachine()
        assertTrue(machine.transition(CastingState.AUTHORIZING))
        assertTrue(machine.transition(CastingState.ERROR))
        assertFalse(machine.transition(CastingState.CASTING))
        assertTrue(machine.transition(CastingState.STOPPING))
        assertFalse(machine.transition(CastingState.ERROR))
        assertTrue(machine.transition(CastingState.IDLE))

        machine.forceTransition(CastingState.CASTING)
        assertTrue(machine.transition(CastingState.ERROR))
        assertTrue(machine.transition(CastingState.STOPPING))
        assertTrue(machine.transition(CastingState.IDLE))
    }

    @Test
    fun repeatedStartRequestsAreDeduplicatedByStateMachine() {
        val machine = CastingStateMachine()
        assertTrue(machine.transition(CastingState.AUTHORIZING))
        assertTrue(machine.transition(CastingState.AUTHORIZING))
        assertTrue(machine.transition(CastingState.STARTING))
        assertFalse(machine.transition(CastingState.AUTHORIZING))
        assertEquals(CastingState.STARTING, machine.state)
    }

    @Test
    fun onlyStoppingCanReturnToIdle() {
        val machine = CastingStateMachine()
        assertTrue(machine.transition(CastingState.AUTHORIZING))
        assertFalse(machine.transition(CastingState.IDLE))
        assertTrue(machine.transition(CastingState.STOPPING))
        assertTrue(machine.transition(CastingState.IDLE))
    }
}
