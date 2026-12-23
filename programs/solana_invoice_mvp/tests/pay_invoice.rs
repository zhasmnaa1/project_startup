use {
    anchor_lang::{
        prelude::Pubkey, solana_program::instruction::Instruction, solana_program::system_program,
        AccountDeserialize, InstructionData, ToAccountMetas,
    },
    litesvm::LiteSVM,
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
};

fn send_instruction(svm: &mut LiteSVM, payer: &Keypair, instruction: Instruction) -> bool {
    let blockhash = svm.latest_blockhash();
    let message = Message::new_with_blockhash(&[instruction], Some(&payer.pubkey()), &blockhash);
    let transaction =
        VersionedTransaction::try_new(VersionedMessage::Legacy(message), &[payer]).unwrap();
    svm.send_transaction(transaction).is_ok()
}

#[test]
fn invoice_payment_rejects_self_and_replay() {
    let program_id = solana_invoice_mvp::id();
    let merchant = Keypair::new();
    let buyer = Keypair::new();
    let order_id = "INV-TEST".to_owned();
    let amount = 200_000_000;
    let invoice = Pubkey::find_program_address(
        &[b"invoice", merchant.pubkey().as_ref(), order_id.as_bytes()],
        &program_id,
    )
    .0;

    let mut svm = LiteSVM::new();
    let program = include_bytes!(concat!(
        env!("CARGO_TARGET_TMPDIR"),
        "/../deploy/solana_invoice_mvp.so"
    ));
    svm.add_program(program_id, program).unwrap();
    svm.airdrop(&merchant.pubkey(), 1_000_000_000).unwrap();
    svm.airdrop(&buyer.pubkey(), 1_000_000_000).unwrap();

    let zero_order_id = "INV-ZERO".to_owned();
    let zero_invoice = Pubkey::find_program_address(
        &[
            b"invoice",
            merchant.pubkey().as_ref(),
            zero_order_id.as_bytes(),
        ],
        &program_id,
    )
    .0;
    let create_zero_invoice = Instruction::new_with_bytes(
        program_id,
        &solana_invoice_mvp::instruction::CreateInvoice {
            amount_lamports: 0,
            order_id: zero_order_id,
        }
        .data(),
        solana_invoice_mvp::accounts::CreateInvoice {
            invoice: zero_invoice,
            merchant: merchant.pubkey(),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    assert!(!send_instruction(&mut svm, &merchant, create_zero_invoice,));
    assert!(svm.get_account(&zero_invoice).is_none());

    let create_invoice = Instruction::new_with_bytes(
        program_id,
        &solana_invoice_mvp::instruction::CreateInvoice {
            amount_lamports: amount,
            order_id,
        }
        .data(),
        solana_invoice_mvp::accounts::CreateInvoice {
            invoice,
            merchant: merchant.pubkey(),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    assert!(send_instruction(&mut svm, &merchant, create_invoice));

    let pay_with = |payer: &Keypair| {
        Instruction::new_with_bytes(
            program_id,
            &solana_invoice_mvp::instruction::PayInvoice {}.data(),
            solana_invoice_mvp::accounts::PayInvoice {
                invoice,
                payer: payer.pubkey(),
                merchant: merchant.pubkey(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    };

    assert!(!send_instruction(&mut svm, &merchant, pay_with(&merchant),));
    let invoice_account = svm.get_account(&invoice).unwrap();
    let mut invoice_data: &[u8] = &invoice_account.data;
    assert!(
        !solana_invoice_mvp::Invoice::try_deserialize(&mut invoice_data)
            .unwrap()
            .is_paid
    );

    let merchant_before = svm.get_account(&merchant.pubkey()).unwrap().lamports;
    let buyer_before = svm.get_account(&buyer.pubkey()).unwrap().lamports;
    assert!(send_instruction(&mut svm, &buyer, pay_with(&buyer)));
    assert!(!send_instruction(&mut svm, &buyer, pay_with(&buyer)));

    let merchant_after = svm.get_account(&merchant.pubkey()).unwrap().lamports;
    let buyer_after = svm.get_account(&buyer.pubkey()).unwrap().lamports;
    assert_eq!(merchant_after - merchant_before, amount);
    assert!(buyer_before - buyer_after >= amount);

    let invoice_account = svm.get_account(&invoice).unwrap();
    let mut invoice_data: &[u8] = &invoice_account.data;
    assert!(
        solana_invoice_mvp::Invoice::try_deserialize(&mut invoice_data)
            .unwrap()
            .is_paid
    );
}
